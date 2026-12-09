import { randomUUID } from "node:crypto";
import { z } from "zod/v4";
import { StoreError, StoreInstallJobSchema, StoreServiceIdSchema, StoreSlugSchema, StoreWorksWithSchema, type StoreInstallFailureCode, type StoreInstallJob, type StoreListingView } from "@matrix-os/contracts/store";
import type { AppGalleryService } from "../app-gallery/service.js";
import { GalleryError } from "../app-gallery/filesystem.js";
import type { StoredPlan } from "./install-plan.js";
import type { StoreSignedArtifact } from "@matrix-os/contracts/store";
import { verifySignedArtifact, type StoreKeyring } from "./artifact-verify.js";
import { assertNoAppStorageAlias, assertSlugNotHeldByAnotherListing, claimFreeStoreNamespace, installCommunityApp, installRecordPath, pathExists, provisionStoreAppTables, readCapabilityGrant, readInstallRecord, readRecordFile, restoreCapabilityGrant, restoreCapabilityGrantIfUnchanged, writeCapabilityGrants, writeFirstPartyInstallRecord, type StoreAppRegistry, type StoreNamespaceLookup } from "./community-installer.js";
import { isGalleryInstall } from "./installed.js";
import { resolveWithinHome } from "../path-security.js";
import { withOwnerFileMutation } from "../owner-file-mutations.js";
// From the contracts, not the gallery service: that module resolves bundled files when it loads.
import { createStoreStateFile, readInstallCheckpoints, removeInstallCheckpoint, writeInstallCheckpoint } from "./staging.js";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";
import { MAX_APP_MANIFEST_BYTES } from "../app-runtime/app-index.js";
import { GALLERY_APP_TABLES } from "@matrix-os/contracts/app-gallery";
import { normalizeAppStorageSlug } from "../app-db-types.js";

export const MAX_RUNNING_INSTALLS = 2;
export const MAX_QUEUED_INSTALLS = 8;
const MAX_RETAINED_JOBS = 64;
/** A job a stop keeps interrupting is given up after this many resumes, not retried at every start. */
const MAX_RESUMES = 2;

const JOB_RETENTION_MS = 24 * 60 * 60_000;
const JOB_SWEEP_MS = 60 * 60_000;
const NO_PROGRESS_MS = 90_000;
const DEADLINE_MS = 10 * 60_000;
const SHUTDOWN_MS = 5_000;

const JobEntrySchema = z.strictObject({
  job: StoreInstallJobSchema,
  slug: StoreSlugSchema,
  inputs: z.strictObject({
    planId: z.uuid(),
    planRevision: z.number().int().min(1),
    skipped: z.array(StoreServiceIdSchema).max(8),
    integrations: z.array(StoreWorksWithSchema).max(8),
  }).optional(),
  artifactVersionId: z.string().max(120).optional(),
  /** How often this job was put back in the queue after a stop interrupted it while it ran. */
  resumes: z.number().int().min(0).max(MAX_RESUMES).optional(),
});
type JobEntry = z.infer<typeof JobEntrySchema>;
const terminal = (job: StoreInstallJob) => job.state === "installed" || job.state === "failed";

type PublishedInstall = Pick<StoreInstallJob, "stepsDone"> & { launchPath: string };

type JobListing = Pick<StoreListingView, "id" | "slug" | "name" | "version" | "firstParty" | "worksWith">;
interface JobRequest { id: string; listing: JobListing; skipped: readonly string[] }

/** What a queued job runs with: the listing and choices its plan was started with. */
function queuedRequest(entry: JobEntry): JobRequest | undefined {
  const { job, slug, inputs } = entry;
  if (job.state !== "planned" || !inputs) return;
  return { id: job.id, listing: {
    id: job.listingId, slug, name: job.name, version: job.version, firstParty: job.firstParty, worksWith: inputs.integrations,
  }, skipped: inputs.skipped };
}
interface ActiveJob {
  id: string;
  controller: AbortController;
  deadline: ReturnType<typeof setTimeout>;
  noProgress: ReturnType<typeof setTimeout>;
  task: Promise<void>;
}
export interface StoreInstallJobTiming { deadlineMs?: number; noProgressMs?: number; shutdownMs?: number }

function actionSet(caps: readonly { id: string; actions: readonly string[] }[]): string {
  return caps.flatMap(c => c.actions.map(a => `${c.id}.${a}`)).sort().join(",");
}

/**
 * Whether a job was started with the permission review this request made: the same declared
 * access, and the same services left out ("Install without"). Order is not a difference.
 */
function sameChoices(inputs: NonNullable<JobEntry["inputs"]>, skipped: readonly string[], declared: JobListing["worksWith"]): boolean {
  const key = (ids: readonly string[]) => [...new Set(ids)].sort().join(",");
  return key(inputs.skipped) === key(skipped) && actionSet(inputs.integrations) === actionSet(declared);
}

/** The downloaded version and its declared access must be the ones the owner saw in the plan. */
function matchesPlan(signed: StoreSignedArtifact, listing: JobListing): boolean {
  return signed.version === listing.version && actionSet(signed.capabilities) === actionSet(listing.worksWith);
}

export interface CommunityInstallDeps {
  homePath: string;
  download(listingId: string, signal: AbortSignal): Promise<StoreSignedArtifact>;
  /**
   * Asked right before the downloaded release is published (after staging and any migration): a
   * rejection publishes nothing. This is where an org approval revoked during the install stops it.
   */
  authorize?(signed: StoreSignedArtifact): Promise<void>;
  keyring(): Promise<StoreKeyring>;
  namespaceExists?: StoreNamespaceLookup;
}

/**
 * `homePath` is where first-party grants are written; without it a first-party install fails.
 * `tables` is the owner database's app registry: an app's tables are created through it before
 * the app is published, and the "tables" progress line is reported only after that succeeded.
 * `namespaceExists` asks the owner database whether data is already kept under a slug: a
 * first-party install checks it like a community install does.
 */
export function createStoreInstallJobs(options: {
  gallery: AppGalleryService; homePath?: string; community?: CommunityInstallDeps; tables?: StoreAppRegistry | null;
  namespaceExists?: StoreNamespaceLookup;
  now?: () => number; timing?: StoreInstallJobTiming; recovered?: Promise<void>; canResumeQueued?: () => boolean | Promise<boolean>;
  mutateApp?: <T>(slug: string, operation: () => Promise<T>) => Promise<T>;
  onChange?: (job: StoreInstallJob) => void; onInstalled?: (job: StoreInstallJob) => void | Promise<void>;
}) {
  const now = options.now ?? Date.now;
  const home = options.homePath ?? options.community?.homePath;
  const file = home ? createStoreStateFile(home, "jobs", "state.json", z.array(JobEntrySchema).max(MAX_RETAINED_JOBS), 1024 * 1024) : null;
  let jobs = new Map<string, JobEntry>();
  let writes = Promise.resolve();
  const queue: JobRequest[] = [];
  // Two runnable slots. Timed-out work that has yet to exit stays tracked up to MAX_RETAINED_JOBS.
  const active = new Set<ActiveJob>();
  const unsettled = new Set<ActiveJob>();
  let closed = false;
  let closing: Promise<void> | undefined;

  function prune(entries: Map<string, JobEntry>): void {
    const finished = [...entries.values()].filter(entry => terminal(entry.job))
      .sort((a, b) => a.job.updatedAt.localeCompare(b.job.updatedAt));
    for (const { job } of finished) {
      if (entries.size > MAX_RETAINED_JOBS || now() - Date.parse(job.updatedAt) >= JOB_RETENTION_MS) entries.delete(job.id);
    }
  }

  function save<T>(edit: (entries: Map<string, JobEntry>) => T): Promise<T> {
    const write = writes.then(async () => {
      const next = new Map(jobs);
      const result = edit(next);
      prune(next);
      if (result !== undefined || next.size !== jobs.size) await file?.write([...next.values()]);
      jobs = next;
      return result;
    });
    writes = write.then(() => undefined, (error: unknown) => {
      console.warn("[store] install progress could not be saved", error instanceof Error ? error.name : "UnknownError");
    });
    return write;
  }

  async function transition(id: string, patch: Partial<StoreInstallJob>, artifactVersionId?: string): Promise<StoreInstallJob | undefined> {
    const next = await save(entries => {
      const entry = entries.get(id);
      if (!entry || terminal(entry.job)) return undefined;
      const job = { ...entry.job, ...patch, revision: entry.job.revision + 1, updatedAt: new Date(now()).toISOString() };
      entries.set(id, { ...entry, job, ...(artifactVersionId ? { artifactVersionId } : {}) });
      return job;
    });
    if (next) {
      if (!terminal(next)) {
        const work = [...active].find(current => current.id === id);
        if (work && !work.controller.signal.aborted) work.noProgress.refresh();
      }
      options.onChange?.(next);
    }
    return next;
  }

  /**
   * Whether the app this job installs is on the computer as this job would leave it: its record
   * and its manifest name this listing and version. Read from disk, whatever the job says.
   */
  async function committed(entry: JobEntry): Promise<boolean> {
    if (!home) return false;
    // A checkpoint the start-up reconcile left is a publication it could not decide yet.
    if ((await readInstallCheckpoints(home)).some(saved => saved.slug === entry.slug)) return false;
    const record = await readInstallRecord(home, entry.slug);
    if (record?.listingId !== entry.job.listingId || record.version !== entry.job.version) return false;
    const path = `apps/${entry.slug}`;
    if (entry.job.firstParty) return isGalleryInstall(home, entry.slug, path);
    if (!entry.artifactVersionId || record.versionId !== entry.artifactVersionId) return false;
    const manifest = await readBoundedJsonFileWithIdentity(resolveWithinHome(home, `${path}/matrix.json`)!, MAX_APP_MANIFEST_BYTES);
    const provenance = z.object({ installed_from: z.object({ store: z.object({ listingId: z.string(), versionId: z.string() }) }) })
      .safeParse(manifest?.value).data?.installed_from.store;
    return provenance?.listingId === record.listingId && provenance.versionId === record.versionId;
  }

  const publishingStep = (job: StoreInstallJob) => job.firstParty ? 3 : 4;
  const stalled = (job: StoreInstallJob) => ({
    state: "failed" as const, errorCode: "stalled" as const, failedStep: Math.min(job.stepsDone, publishingStep(job)),
  });
  const stalledWhilePublishing = (job: StoreInstallJob) => job.state === "failed" && job.errorCode === "stalled" && job.failedStep === publishingStep(job);

  /**
   * The app is published, so the job is installed: saved before anything else can fail or time
   * out. A watchdog may have recorded `stalled` while the publication was finishing (the copy
   * cannot be aborted); what is on the computer wins over that. Any other terminal result stays.
   */
  async function settleInstalled(id: string, result: PublishedInstall): Promise<StoreInstallJob | undefined> {
    const next = await save(entries => {
      const entry = entries.get(id);
      if (!entry || (terminal(entry.job) && entry.job.errorCode !== "stalled")) return undefined;
      const job: StoreInstallJob = { ...entry.job, ...result, state: "installed", errorCode: null, failedStep: null, revision: entry.job.revision + 1, updatedAt: new Date(now()).toISOString() };
      entries.set(id, { ...entry, job });
      return job;
    });
    if (next) options.onChange?.(next);
    return next;
  }

  /** After the result is saved. A report that fails is logged: the install itself succeeded. */
  async function reportInstalled(job: StoreInstallJob): Promise<void> {
    try { await options.onInstalled?.(job); }
    catch (error) { console.warn("[store] install could not be reported", error instanceof Error ? error.name : "UnknownError"); }
  }

  /**
   * A stop interrupted this job while it ran. Its inputs are saved and its half-done changes are
   * put back by the checkpoint reconcile, so it goes back in the queue and runs again from the
   * start, at most MAX_RESUMES times. A job without inputs, or out of resumes, is `stalled`.
   */
  async function interrupted(id: string): Promise<StoreInstallJob | undefined> {
    const next = await save(entries => {
      const entry = entries.get(id);
      if (!entry || terminal(entry.job)) return undefined;
      if (entry.job.state === "planned" && entry.inputs) return entry.job;
      const resumes = (entry.resumes ?? 0) + 1;
      const patch = entry.inputs && resumes <= MAX_RESUMES
        ? { state: "planned" as const, stepsDone: 0, errorCode: null, failedStep: null, launchPath: null }
        : stalled(entry.job);
      const job: StoreInstallJob = { ...entry.job, ...patch, revision: entry.job.revision + 1, updatedAt: new Date(now()).toISOString() };
      entries.set(id, { ...entry, job, ...(patch.state === "planned" ? { resumes } : {}) });
      return job;
    });
    if (next) options.onChange?.(next);
    return next;
  }

  async function recover(): Promise<void> {
    await options.recovered;
    if (closed) return;
    try {
      const saved = await file?.read();
      if (!saved) return;
      for (const entry of saved) jobs.set(entry.job.id, entry);
      await save(entries => {
        for (const [id, entry] of entries) if (now() - Date.parse(entry.job.updatedAt) >= JOB_RETENTION_MS) entries.delete(id);
      });
      for (const entry of [...jobs.values()]) {
        // A finished job is final, except one saved as `stalled` at its publishing step: the
        // watchdog of an earlier gateway could save that while the app was being published.
        if (terminal(entry.job) && !stalledWhilePublishing(entry.job)) continue;
        // Published before the stop, with only the result unsaved: installed, nothing to run again.
        const installed = await committed(entry).catch((error: unknown) => {
          console.warn("[store] could not verify recovered install", error instanceof Error ? error.name : "UnknownError");
          return false;
        });
        if (installed) {
          const job = await settleInstalled(entry.job.id, { stepsDone: entry.job.firstParty ? 4 : 5, launchPath: `apps/${entry.slug}` });
          if (job) await reportInstalled(job);
          continue;
        }
        if (terminal(entry.job)) continue;
        // Queued, or interrupted while it ran: `options.recovered` has put its half-done changes
        // back, so it runs again from its saved inputs. Not while installs are paused.
        const resumable = (await options.canResumeQueued?.()) !== false && queue.length < MAX_RUNNING_INSTALLS + MAX_QUEUED_INSTALLS;
        const job = resumable ? await interrupted(entry.job.id) : await transition(entry.job.id, stalled(entry.job));
        const request = job?.state === "planned" ? queuedRequest(jobs.get(job.id)!) : undefined;
        if (request) queue.push(request);
      }
      pump();
    } catch (error) {
      console.warn("[store] install progress recovery failed", error instanceof Error ? error.name : "UnknownError");
    }
  }
  const ready = recover();
  const sweeper = setInterval(() => {
    void ready.then(() => save(() => undefined)).catch((error: unknown) => {
      console.warn("[store] install progress sweep failed", error instanceof Error ? error.name : "UnknownError");
    });
  }, JOB_SWEEP_MS);
  sweeper.unref();

  function failureCode(error: unknown): StoreInstallFailureCode {
    if (error instanceof GalleryError && error.status === 503 && /busy/i.test(error.message)) return "busy";
    if (error instanceof StoreError && error.code === "busy") return "busy";
    // The slug is taken (an app folder, or another listing's kept data): retrying cannot help.
    if ((error instanceof StoreError && error.code === "conflict") || (error instanceof GalleryError && error.status === 409)) return "conflict";
    return "publish_failed";
  }

  async function runFirstParty(id: string, listing: JobListing, skipped: readonly string[], signal: AbortSignal): Promise<PublishedInstall | undefined> {
    await transition(id, { state: "staging", stepsDone: 1 });
    const slug = listing.slug;
    // R-IN-7: every Store install writes the exact grant its dialog listed: the declared services
    // and actions minus what the owner skipped, and an explicit empty grant when it declares none.
    // Without an entry, a first-party app may use every connected service. The grant is written
    // before the app exists, so no moment (and no failure) leaves the app visible with more access
    // than the owner approved; a failed install puts the previous entry back.
    let restoreGrant: (() => Promise<void>) | null = null;
    let tablesFailed = false;
    try {
      if (!options.homePath) throw new StoreError("unavailable");
      const homePath = options.homePath;
      const launchPath = `apps/${slug}`;
      const target = resolveWithinHome(homePath, launchPath);
      if (!target) throw new StoreError("invalid_request");
      const alreadyInstalled = async (claimNamespace = false) => {
        signal.throwIfAborted();
        const owned = await assertSlugNotHeldByAnotherListing(homePath, slug, listing.id);
        if (!await pathExists(target)) {
          // The gallery index can reserve the same slug from a nested owner app.
          const listed = (await options.gallery.list()).find(app => app.id === slug);
          if (listed?.installed) throw new StoreError("conflict");
          if (claimNamespace) {
            // The same rule as a community install, before the owner database is touched: data
            // kept under this name is reused only when this starter's own record or reservation
            // holds it. Any other app's schema or key-value data there is a conflict.
            await assertNoAppStorageAlias(homePath, normalizeAppStorageSlug(slug));
            if (!owned) await claimFreeStoreNamespace(homePath, slug, listing.id, { namespaceExists: options.namespaceExists, reserve: Boolean(options.tables), signal });
          }
          return false;
        }
        if (!await isGalleryInstall(homePath, slug, launchPath)) throw new StoreError("conflict");
        return true;
      };
      // A copy of this starter that stopped part way is the gallery's to clear (to Trash), before
      // the folder it left is read as someone else's app. Whatever is still there after this is
      // judged below as before.
      await options.gallery.recoverIncomplete?.(slug).catch((error: unknown) => {
        console.warn("[store] unfinished starter copy not cleared", error instanceof Error ? error.name : "UnknownError");
      });
      if (await withOwnerFileMutation(homePath, () => alreadyInstalled(true))) return { launchPath, stepsDone: 4 };
      await transition(id, { state: "tables", stepsDone: 1 });
      signal.throwIfAborted();
      try { await provisionStoreAppTables(options.tables, { slug, name: listing.name, version: listing.version, manifest: { storage: { tables: GALLERY_APP_TABLES } } }); }
      catch (error) { tablesFailed = true; throw error; }
      signal.throwIfAborted();
      await transition(id, { state: "grants", stepsDone: 2 });
      // The same owner-file lock as community installs and the File API: no lost policy writes.
      const undo = await withOwnerFileMutation(homePath, async () => {
        if (await alreadyInstalled()) return null;
        const before = await readCapabilityGrant(homePath, slug);
        const previousRecord = await readRecordFile(installRecordPath(homePath, slug));
        signal.throwIfAborted();
        await writeInstallCheckpoint(homePath, { slug, listingId: listing.id, startedAt: new Date(now()).toISOString(),
          replacing: false, previousGrant: before, previousRecord, trash: null });
        let written: Awaited<ReturnType<typeof writeCapabilityGrants>>;
        try { written = await writeCapabilityGrants(homePath, slug, listing.worksWith, skipped); }
        catch (error) { await removeInstallCheckpoint(homePath, slug); throw error; }
        // The install record, like a community install's: from now on this slug (and the data
        // kept under it after an uninstall) is this listing's, and no other listing installs here.
        const skip = new Set(skipped);
        let restoreRecord: () => Promise<void>;
        try { restoreRecord = await writeFirstPartyInstallRecord(homePath, slug, listing, listing.worksWith.filter(service => !skip.has(service.id))); }
        catch (error) {
          await restoreCapabilityGrant(homePath, slug, before);
          await removeInstallCheckpoint(homePath, slug);
          throw error;
        }
        // The undo runs under a later hold of the lock, after the gallery install. A grant the owner
        // set in between (a revocation, say) is newer than `before`: it is kept, never overwritten.
        return async () => {
          try {
            if (!await restoreCapabilityGrantIfUnchanged(homePath, slug, written, before)) console.warn("[store] grant changed during the install; the owner's grant is kept");
          } finally { await restoreRecord(); }
          await removeInstallCheckpoint(homePath, slug);
        };
      });
      if (!undo) return { launchPath, stepsDone: 4 };
      // Named for the grant; it puts the install record back as well.
      restoreGrant = () => withOwnerFileMutation(homePath, undo);
      // R-IN-9a: bundled listings keep the existing gallery installer (atomic: staged privately, published last).
      await transition(id, { state: "publishing", stepsDone: 3 });
      signal.throwIfAborted();
      const result = await options.gallery.install(slug);
      // The app was already there, so nothing was installed: what the owner set for it (a
      // revocation included) and its install record stay exactly as they were.
      if (result.status === "already_installed") {
        await restoreGrant();
        restoreGrant = null;
        if (!await isGalleryInstall(homePath, slug, result.path)) throw new StoreError("conflict");
      }
      restoreGrant = null;
      await removeInstallCheckpoint(homePath, slug).catch((error: unknown) => console.warn("[store] install checkpoint not removed", error instanceof Error ? error.name : "UnknownError"));
      return { launchPath: result.path, stepsDone: 4 };
    } catch (error) {
      if (restoreGrant) await restoreGrant().catch((restoreError: unknown) => console.warn("[store] grant rollback failed", restoreError instanceof Error ? restoreError.name : "UnknownError"));
      if (signal.aborted) return;
      console.warn("[store] first-party install failed", error instanceof Error ? error.name : "UnknownError");
      const current = jobs.get(id)!.job;
      await transition(id, { state: "failed", errorCode: tablesFailed ? "tables_failed" : failureCode(error), failedStep: Math.min(current.stepsDone, 3) });
    }
  }

  /** R-IN-9b: download, verify, stage, grants, publish; any failure leaves no visible app. */
  async function runCommunity(id: string, listing: JobListing, skipped: readonly string[], signal: AbortSignal): Promise<PublishedInstall | undefined> {
    const community = options.community;
    let step = 0;
    const advance = async (state: StoreInstallJob["state"], stepsDone: number, versionId?: string) => {
      signal.throwIfAborted();
      step = stepsDone;
      await transition(id, { state, stepsDone }, versionId);
      signal.throwIfAborted();
    };
    try {
      if (!community) throw new StoreError("unavailable");
      await advance("downloading", 0);
      const signed = await community.download(listing.id, signal);
      signal.throwIfAborted();
      if (!matchesPlan(signed, listing) || signed.listingId !== listing.id || signed.slug !== listing.slug) {
        await transition(id, { state: "failed", errorCode: "changed", failedStep: 0 });
        return;
      }
      await advance("verifying", 1, signed.versionId);
      const { files, manifest } = verifySignedArtifact(signed, await community.keyring());
      await advance("staging", 2);
      const result = await installCommunityApp({
        homePath: community.homePath, signed, files, manifest, skipped, jobId: id, tables: options.tables, signal, namespaceExists: community.namespaceExists,
        ...(community.authorize ? { authorize: () => community.authorize!(signed) } : {}),
        onProgress: async phase => {
          if (phase === "staged") await advance("tables", 2);
          if (phase === "tables") await advance("grants", 3);
          if (phase === "grants") await advance("publishing", 4);
        },
      });
      return { launchPath: result.path, stepsDone: 5 };
    } catch (error) {
      if (signal.aborted) return;
      const codes: StoreInstallFailureCode[] = ["download_failed", "verify_failed", "tables_failed", "grants_failed", "publish_failed"];
      const code = codes[Math.min(step, 4)]!;
      console.warn("[store] community install failed", code, error instanceof StoreError ? error.code : error instanceof Error ? error.name : "UnknownError");
      await transition(id, { state: "failed", errorCode: error instanceof StoreError && (error.code === "busy" || error.code === "conflict") ? error.code : code, failedStep: Math.min(step, 4) });
    }
  }

  /**
   * The watchdog fired. A job that is publishing is left as it is: the publication cannot be
   * aborted and may still succeed, so `stalled` would be a result nobody knows yet (a client stops
   * polling on it, and a restart would keep it). Its task settles it either way (pump). Decided
   * inside the save, in order with the transition that may be entering "publishing" right now.
   */
  async function expire(id: string): Promise<void> {
    const next = await save(entries => {
      const entry = entries.get(id);
      if (!entry || terminal(entry.job) || entry.job.state === "publishing") return undefined;
      const job: StoreInstallJob = { ...entry.job, ...stalled(entry.job), revision: entry.job.revision + 1, updatedAt: new Date(now()).toISOString() };
      entries.set(id, { ...entry, job });
      return job;
    });
    if (next) options.onChange?.(next);
  }

  function pump(): void {
    while (!closed && active.size < MAX_RUNNING_INSTALLS && unsettled.size < MAX_RETAINED_JOBS && queue.length > 0) {
      const next = queue.shift()!;
      const { id, listing, skipped } = next;
      const controller = new AbortController();
      const run = listing.firstParty ? runFirstParty : runCommunity;
      let published = false;
      let timedOut = false;
      let reporting: Promise<void> | undefined;
      const apply = async () => {
        controller.signal.throwIfAborted();
        const result = await run(id, listing, skipped, controller.signal);
        if (!result) return;
        // The app is on the computer. From here no deadline and no failure may say otherwise.
        published = true;
        clearTimeout(work.deadline);
        clearTimeout(work.noProgress);
        const job = await settleInstalled(id, result);
        // Started while this install still holds the slug, so what the report queues is ordered
        // before a later uninstall's. Awaited by the task, not here: the slug is free as soon as
        // the job says installed.
        if (job) reporting = reportInstalled(job);
      };
      const task = options.mutateApp ? options.mutateApp(listing.slug, apply) : apply();
      const onTimeout = () => {
        if (controller.signal.aborted) return;
        timedOut = true;
        controller.abort();
        void expire(id).catch((error: unknown) => console.warn("[store] install deadline could not be saved", error instanceof Error ? error.name : "UnknownError"))
          .finally(() => { active.delete(work); pump(); });
      };
      const work: ActiveJob = {
        id, controller,
        deadline: setTimeout(onTimeout, options.timing?.deadlineMs ?? DEADLINE_MS).unref(),
        noProgress: setTimeout(onTimeout, options.timing?.noProgressMs ?? NO_PROGRESS_MS).unref(),
        task: task.then(() => reporting).catch(async (error: unknown) => {
          console.warn("[store] install worker failed", error instanceof Error ? error.name : "UnknownError");
          // A published app is never recorded as a failed install (its result could not be saved).
          if (!published && !controller.signal.aborted) {
            await transition(id, { state: "failed", errorCode: failureCode(error), failedStep: 0 });
          }
        }).then(async () => {
          // The watchdog left a publication open (expire). Its outcome is known now: not published.
          const entry = jobs.get(id);
          if (timedOut && !published && entry) await transition(id, stalled(entry.job));
        }).catch((error: unknown) => {
          console.warn("[store] install failure could not be saved", error instanceof Error ? error.name : "UnknownError");
        }).finally(() => {
          clearTimeout(work.deadline);
          clearTimeout(work.noProgress);
          active.delete(work);
          unsettled.delete(work);
          pump();
        }),
      };
      active.add(work);
      unsettled.add(work);
    }
  }

  async function drain(): Promise<void> {
    queue.length = 0;
    await ready;
    await writes;
    const drained = Promise.all([...unsettled].map(work => work.task));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([drained, new Promise<void>(resolve => { timer = setTimeout(resolve, options.timing?.shutdownMs ?? SHUTDOWN_MS); })]);
    } finally { if (timer) clearTimeout(timer); }
    for (const work of unsettled) {
      clearTimeout(work.deadline);
      clearTimeout(work.noProgress);
      work.controller.abort();
    }
    // Still running at shutdown: back in the queue for the next start, not failed.
    await Promise.all([...unsettled].map(work => interrupted(work.id)));
    await writes;
  }

  return {
    ready,
    async start(stored: StoredPlan, skipped: readonly string[]): Promise<StoreInstallJob> {
      await ready;
      if (closed) throw new StoreError("busy");
      if (stored.plan.incompatible) throw new StoreError("incompatible");
      if (!stored.listing.firstParty && !options.community) throw new StoreError("unavailable");
      const result = await save(entries => {
        if (closed) throw new StoreError("busy");
        let pending = 0;
        for (const { job, inputs } of entries.values()) {
          if (terminal(job)) continue;
          if (job.listingId === stored.listing.id && job.version === stored.listing.version) {
            // The same install only when it grants what this dialog reviewed. Another window's
            // choices are never this one's result: `conflict`, and the owner reviews again.
            if (!inputs || !sameChoices(inputs, skipped, stored.listing.worksWith)) throw new StoreError("conflict");
            return { job, created: false };
          }
          pending += 1;
        }
        if (queue.length >= MAX_QUEUED_INSTALLS || pending >= MAX_RUNNING_INSTALLS + MAX_QUEUED_INSTALLS || unsettled.size >= MAX_RETAINED_JOBS) throw new StoreError("busy");
        const job: StoreInstallJob = {
          id: randomUUID(), listingId: stored.listing.id, name: stored.listing.name, version: stored.listing.version,
          firstParty: stored.listing.firstParty, state: "planned", stepsDone: 0, errorCode: null, failedStep: null, launchPath: null,
          limitedBy: stored.listing.worksWith.filter(s => !s.optional && skipped.includes(s.id)).map(s => s.id),
          revision: 1, updatedAt: new Date(now()).toISOString(),
        };
        entries.set(job.id, { job, slug: stored.listing.slug, inputs: {
          planId: stored.plan.planId, planRevision: stored.plan.planRevision, skipped: [...skipped], integrations: stored.listing.worksWith,
        } });
        return { job, created: true };
      });
      if (result.created && !closed) {
        queue.push({ id: result.job.id, listing: stored.listing, skipped });
        pump();
      }
      return jobs.get(result.job.id)?.job ?? result.job;
    },
    get(id: string): StoreInstallJob | undefined { return jobs.get(id)?.job; },
    close(): Promise<void> {
      if (closing) return closing;
      closed = true;
      clearInterval(sweeper);
      closing = drain();
      return closing;
    },
  };
}

export type StoreInstallJobs = ReturnType<typeof createStoreInstallJobs>;
