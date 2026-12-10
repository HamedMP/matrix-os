import { randomUUID } from "node:crypto";
import { z } from "zod/v4";
import { StoreError, StoreInstallJobSchema, StoreInstallSourceSchema, StoreServiceIdSchema, StoreSlugSchema, StoreWorksWithSchema, firstPartyListingFromGalleryApp, type StoreInstallFailureCode, type StoreInstallJob, type StoreInstallSource, type StoreListing, type StoreListingView } from "@matrix-os/contracts/store";
import type { GalleryAppListing } from "@matrix-os/contracts/app-gallery";
import type { AppGalleryService } from "../app-gallery/service.js";
import { starterRelease } from "./scope-digest.js";
import { GalleryError } from "../app-gallery/filesystem.js";
import type { StoredPlan } from "./install-plan.js";
import type { StoreSignedArtifact } from "@matrix-os/contracts/store";
import { verifySignedArtifact, type StoreKeyring } from "./artifact-verify.js";
import { StoreCommitPendingError, authorizePublication, assertNoAppStorageAlias, assertSlugNotHeldByAnotherListing, claimFreeStoreNamespace, firstPartyInstallWrites, installCommunityApp, installRecordPath, pathExists, provisionStoreAppTables, readCapabilityGrant, readInstallRecord, readRecordFile, restoreCapabilityGrant, restoreCapabilityGrantIfUnchanged, writeCapabilityGrants, writeFirstPartyInstallRecord, type StoreAppRegistry, type StoreNamespaceLookup } from "./community-installer.js";
import { isGalleryInstall } from "./installed.js";
import { resolveWithinHome } from "../path-security.js";
import { withOwnerFileMutation } from "../owner-file-mutations.js";
// From the contracts, not the gallery service: that module resolves bundled files when it loads.
import { assertCheckpointFoldersNotLinked, createStoreStateFile, isUndecidedCheckpoint, readInstallCheckpoint, readInstallCheckpoints, removeInstallCheckpoint, writeInstallCheckpoint } from "./staging.js";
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
/** Saved work that waits for an answer (a commit's result, the install switch) asks again after this long, doubling up to the cap. */
const RETRY_MS = 1_000;
const MAX_RETRY_MS = 60_000;
/** Apps without a job whose publication is asked about again in the background (the checkpoint reader's own cap). */
const MAX_UNDECIDED_APPS = 50;

const JobEntrySchema = z.strictObject({
  job: StoreInstallJobSchema,
  slug: StoreSlugSchema,
  inputs: z.strictObject({
    planId: z.uuid(),
    planRevision: z.number().int().min(1),
    skipped: z.array(StoreServiceIdSchema).max(8),
    integrations: z.array(StoreWorksWithSchema).max(8),
    /** The Store entry point the install was started from; reported with the install. */
    source: StoreInstallSourceSchema.optional(),
  }).optional(),
  artifactVersionId: z.string().max(120).optional(),
  /** How often this job was put back in the queue after a stop interrupted it while it ran. */
  resumes: z.number().int().min(0).max(MAX_RESUMES).optional(),
  /**
   * The app was published and the owner database did not say whether its tables committed. The
   * job stays "publishing" (neither installed nor failed) until the installer's checkpoint for the
   * app is decided; it is never run again, and never timed out, in between.
   */
  awaitingCommit: z.literal(true).optional(),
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
export interface StoreInstallJobTiming {
  deadlineMs?: number; noProgressMs?: number; shutdownMs?: number;
  /** First wait before saved work that needs an answer asks again. */
  retryMs?: number;
  /** How long a starter's publication holds the owner-file lock for the org's answer. */
  authorizeMs?: number;
}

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

/** The bundled starter is not the release this job's plan was made for: the owner reviews again. */
class StarterChangedError extends StoreError {
  constructor() { super("conflict"); }
}

/** The Store listing of a starter as the gallery's bundle defines it now; null when it has none, or not one the Store can list. */
function bundledStarterListing(app: GalleryAppListing | undefined): StoreListing | null {
  if (!app) return null;
  // The date is not compared: only the release and the access it declares are.
  try { return firstPartyListingFromGalleryApp(app, new Date(0).toISOString()); }
  catch (error) { if (error instanceof z.ZodError) return null; throw error; }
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
  now?: () => number; timing?: StoreInstallJobTiming; recovered?: Promise<void>;
  /**
   * Whether saved installs may run now (the install switch). "unknown": nobody can say yet (the
   * platform has not answered since this start). Saved jobs then stay as they are and the question
   * is asked again, with a growing wait: an outage is not a reason to fail them.
   */
  canResumeQueued?: () => boolean | "unknown" | Promise<boolean | "unknown">;
  /**
   * Decides the installer's checkpoint of one app whose commit result was unknown
   * (reconcileInterruptedInstalls for that app): the app is kept or taken back, or the checkpoint
   * stays when the database still cannot answer. Absent: only a start decides.
   */
  decideCommit?: (slug: string) => Promise<void>;
  /**
   * Whether a Made by Matrix app may be installed right now (the install switch, the org's
   * approval): it rejects when not. Asked when the job runs, before anything is provisioned or
   * written; again before the publication waits for the owner-file lock; and a last time by the
   * gallery with that lock held (bounded by `timing.authorizeMs`), right before it copies. A
   * rejection installs nothing; `paused` is the job's result as it is.
   */
  authorizeStarter?: (listing: { id: string; slug: string; version: string; worksWith: StoreListingView["worksWith"] }) => Promise<void>;
  mutateApp?: <T>(slug: string, operation: () => Promise<T>) => Promise<T>;
  onChange?: (job: StoreInstallJob) => void;
  /** After the result is saved. `source` is the entry point the install was started from (`other` when it named none). */
  onInstalled?: (job: StoreInstallJob, source: StoreInstallSource) => void | Promise<void>;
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

  /**
   * False until the start has looked at every saved job (recover). A job saved as `stalled` at
   * its publishing step is not final before that: the start may find its app installed, or its
   * publication still undecided. Until then it does not age out, however old it is.
   */
  let savedJobsExamined = false;

  function prune(entries: Map<string, JobEntry>): void {
    const finished = [...entries.values()].filter(entry => terminal(entry.job) && (savedJobsExamined || !stalledWhilePublishing(entry.job)))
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
    if (await readInstallCheckpoint(home, entry.slug)) return false;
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
      const { awaitingCommit: _decided, ...rest } = entry;
      entries.set(id, { ...rest, job });
      return job;
    });
    if (next) options.onChange?.(next);
    return next;
  }

  /**
   * The app is published and nobody can say yet whether its tables committed (the installer kept
   * its checkpoint). The job stays "publishing", saved as waiting for that answer.
   */
  async function awaitCommit(id: string): Promise<void> {
    await save(entries => {
      const entry = entries.get(id);
      if (!entry || terminal(entry.job)) return undefined;
      entries.set(id, { ...entry, awaitingCommit: true });
      return true;
    });
    retryDelay = options.timing?.retryMs ?? RETRY_MS;
    scheduleRetry();
  }

  /**
   * A start found this job neither finished nor saved as waiting. When the installer's checkpoint
   * for its app carries a commit marker for the release this job downloaded, the job had
   * published the app and the gateway stopped before it could save that (or a shutdown put the
   * job back in the queue while it was publishing). It is saved as waiting now and returned;
   * undefined when the checkpoint is not this job's publication.
   */
  async function waitingForCommit(entry: JobEntry): Promise<JobEntry | undefined> {
    if (!home || entry.job.firstParty || !entry.artifactVersionId) return;
    const checkpoint = (await readInstallCheckpoint(home, entry.slug))?.checkpoint;
    if (!checkpoint?.commit || checkpoint.listingId !== entry.job.listingId || checkpoint.commit.versionId !== entry.artifactVersionId) return;
    const job = await save(entries => {
      const current = entries.get(entry.job.id);
      // `stalled` at the publishing step was a watchdog's guess; the checkpoint says it published.
      if (!current || (terminal(current.job) && !stalledWhilePublishing(current.job))) return undefined;
      const next: StoreInstallJob = { ...current.job, state: "publishing", stepsDone: 4, errorCode: null, failedStep: null, launchPath: null, revision: current.job.revision + 1, updatedAt: new Date(now()).toISOString() };
      entries.set(entry.job.id, { ...current, job: next, awaitingCommit: true });
      return next;
    });
    if (!job) return;
    options.onChange?.(job);
    return jobs.get(job.id);
  }

  /** The commit never happened and the installer took the app back: a definite "didn't install". */
  async function settleNotCommitted(id: string): Promise<void> {
    const next = await save(entries => {
      const entry = entries.get(id);
      if (!entry || terminal(entry.job)) return undefined;
      const job: StoreInstallJob = { ...entry.job, state: "failed", errorCode: "publish_failed", failedStep: publishingStep(entry.job), launchPath: null, revision: entry.job.revision + 1, updatedAt: new Date(now()).toISOString() };
      const { awaitingCommit: _decided, ...rest } = entry;
      entries.set(id, { ...rest, job });
      return job;
    });
    if (next) options.onChange?.(next);
  }

  /**
   * Settles one job that waits for its commit result from what the installer's checkpoint became.
   * Returns false while the checkpoint is still undecided (the database cannot answer). `decide`
   * asks for the decision first; a start has already asked for every checkpoint.
   */
  async function settleAwaitingCommit(entry: JobEntry, decide: boolean): Promise<boolean> {
    if (!home) return false;
    // One hold of the app guard for the decision, the job's result and the report it queues.
    // Nothing else changes this app in between: an uninstall or an update starts only after all
    // three, so what it finds is the settled app, and its own report is queued after this one.
    const settle = async (): Promise<boolean> => {
      if (decide && options.decideCommit) await options.decideCommit(entry.slug);
      if (await readInstallCheckpoint(home, entry.slug)) return false;
      if (await committed(entry)) {
        const job = await settleInstalled(entry.job.id, { stepsDone: entry.job.firstParty ? 4 : 5, launchPath: `apps/${entry.slug}` });
        if (job) await reportInstalled(job);
      } else {
        await settleNotCommitted(entry.job.id);
      }
      return true;
    };
    try {
      return await (options.mutateApp ? options.mutateApp(entry.slug, settle) : settle());
    } catch (error) {
      // Busy with another change of this app, or the files could not be read: asked again later.
      console.warn("[store] commit result not settled yet", error instanceof StoreError ? error.code : error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }

  // Saved jobs the start could not resume because nobody knew the install switch (bounded by the saved jobs).
  const deferred = new Set<string>();
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = options.timing?.retryMs ?? RETRY_MS;
  let retrying: Promise<void> | null = null;
  /**
   * Apps whose publication waits for its commit result with no job to settle it: an update (it
   * runs inside its request, which has answered by then). They are asked about again with the
   * waiting jobs. An app leaves once its checkpoint is decided; there is one checkpoint an app,
   * and past the cap an app is left to its next request or the next start.
   */
  const undecidedApps = new Set<string>();

  /** Asks for the decision of one such app. True once nothing of it waits here any more. */
  async function decideUndecidedApp(slug: string): Promise<boolean> {
    if (!home) return true;
    const decide = async (): Promise<boolean> => {
      // Gone, or not one this build can decide (an unreadable journal waits for a build that can).
      if (!(await readInstallCheckpoint(home, slug))?.checkpoint?.commit) return true;
      // A job waits for this checkpoint: it settles it, and reports the install.
      if ([...jobs.values()].some(entry => entry.slug === slug && entry.awaitingCommit && !terminal(entry.job))) return true;
      await options.decideCommit!(slug);
      return !(await readInstallCheckpoint(home, slug))?.checkpoint?.commit;
    };
    try { return await (options.mutateApp ? options.mutateApp(slug, decide) : decide()); }
    catch (error) {
      // Busy with another change of this app, or the files could not be read: asked again later.
      console.warn("[store] pending publication not decided yet", error instanceof StoreError ? error.code : error instanceof Error ? error.name : "UnknownError");
      return false;
    }
  }

  /** Starts asking again for this app when its checkpoint waits for a commit result. It never rejects. */
  async function watchUndecidedApp(slug: string): Promise<void> {
    try {
      if (closed || !home || !options.decideCommit || undecidedApps.has(slug) || undecidedApps.size >= MAX_UNDECIDED_APPS) return;
      // A home whose checkpoint folder is a link is not watched: no decision could act on it.
      await assertCheckpointFoldersNotLinked(home);
      if (!(await readInstallCheckpoint(home, slug))?.checkpoint?.commit) return;
      undecidedApps.add(slug);
      retryDelay = options.timing?.retryMs ?? RETRY_MS;
      scheduleRetry();
    } catch (error) {
      console.warn("[store] pending publication not watched", error instanceof Error ? error.name : "UnknownError");
    }
  }

  function scheduleRetry(): void {
    if (closed || retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = undefined; void retryWaiting(); }, retryDelay);
    retryTimer.unref();
    retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
  }

  /** Asks again for everything saved work waits on. One pass at a time; it never rejects. */
  function retryWaiting(): Promise<void> {
    retrying ??= (async () => {
      let waiting = false;
      for (const entry of [...jobs.values()]) {
        if (closed) return;
        if (entry.awaitingCommit && !terminal(entry.job) && !await settleAwaitingCommit(entry, true)) waiting = true;
      }
      for (const slug of [...undecidedApps]) {
        if (closed) return;
        if (await decideUndecidedApp(slug)) undecidedApps.delete(slug);
        else waiting = true;
      }
      if (!closed && deferred.size > 0 && !await resumeSaved([...deferred])) waiting = true;
      if (waiting) scheduleRetry();
      else retryDelay = options.timing?.retryMs ?? RETRY_MS;
    })().catch((error: unknown) => {
      console.warn("[store] waiting installs could not be checked", error instanceof Error ? error.name : "UnknownError");
      scheduleRetry();
    }).finally(() => { retrying = null; });
    return retrying;
  }

  /**
   * Puts saved jobs (queued, or interrupted while they ran) back in the queue when the install
   * switch allows it. Returns false when the switch is not known yet: the jobs are left exactly
   * as saved, to be asked about again. A definite "off" ends them as `paused`; a full queue, as
   * `stalled`.
   */
  async function resumeSaved(ids: readonly string[]): Promise<boolean> {
    for (const id of ids) {
      const entry = jobs.get(id);
      if (!entry || terminal(entry.job) || entry.awaitingCommit) { deferred.delete(id); continue; }
      const allowed = (await options.canResumeQueued?.()) ?? true;
      if (closed) return true;
      if (allowed === "unknown") { deferred.add(id); continue; }
      deferred.delete(id);
      const resumable = allowed && queue.length < MAX_RUNNING_INSTALLS + MAX_QUEUED_INSTALLS;
      // Recovery has already put the job's half-done changes back, so "paused" is a final answer.
      const job = resumable ? await interrupted(id) : await transition(id, allowed ? stalled(entry.job) : { ...stalled(entry.job), errorCode: "paused" });
      const request = job?.state === "planned" ? queuedRequest(jobs.get(job.id)!) : undefined;
      if (request) queue.push(request);
    }
    pump();
    return deferred.size === 0;
  }

  /** After the result is saved. A report that fails is logged: the install itself succeeded. */
  async function reportInstalled(job: StoreInstallJob): Promise<void> {
    try { await options.onInstalled?.(job, jobs.get(job.id)?.inputs?.source ?? "other"); }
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
      // Published and waiting for its commit result: settled from its checkpoint, never run again.
      if (entry.awaitingCommit) return undefined;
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
      // Only finished jobs age out (prune, inside the save). One that is not finished is still
      // someone's question, however old: it is settled, resumed or failed below, never dropped.
      await save(() => undefined);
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
        // Saved as `stalled` while it was publishing (see above); otherwise not finished.
        const stalledJob = terminal(entry.job);
        // `options.recovered` has asked the database about every checkpoint. One that is still
        // there for this job's release is a publication nobody could decide: the job waits for
        // that answer, whether or not the gateway that published it got to save that it waits
        // (and even when its watchdog saved it as stalled meanwhile).
        const waiting = entry.awaitingCommit && !stalledJob ? entry : await waitingForCommit(entry);
        if (waiting) {
          // The checkpoint is gone (taken back: not installed), or still undecided.
          if (!await settleAwaitingCommit(waiting, false)) scheduleRetry();
          continue;
        }
        // Not on the computer and nothing left to decide: `stalled` was the answer.
        if (stalledJob) continue;
        // Queued, or interrupted while it ran: `options.recovered` has put its half-done changes
        // back, so it runs again from its saved inputs. Not while installs are paused; and while
        // nobody can say whether they are (no switch answer yet), it stays saved as it is.
        await resumeSaved([entry.job.id]);
      }
      if (deferred.size > 0) scheduleRetry();
      pump();
    } catch (error) {
      console.warn("[store] install progress recovery failed", error instanceof Error ? error.name : "UnknownError");
    } finally {
      // Every saved job was looked at (or could not be read): from here `stalled` jobs age out too.
      savedJobsExamined = true;
      await save(() => undefined).catch((error: unknown) => console.warn("[store] install progress sweep failed", error instanceof Error ? error.name : "UnknownError"));
    }
  }
  /**
   * After the saved jobs, whatever they were: a checkpoint the start could not decide (the owner
   * database was away) and that no job waits for is an update's. It is asked about again from
   * here on.
   */
  async function watchUndecidedCheckpoints(): Promise<void> {
    try {
      if (home && !closed) for (const { slug } of await readInstallCheckpoints(home)) await watchUndecidedApp(slug);
    } catch (error) {
      console.warn("[store] pending publications not read", error instanceof Error ? error.name : "UnknownError");
    }
  }
  const ready = recover().then(watchUndecidedCheckpoints);
  const sweeper = setInterval(() => {
    void ready.then(() => save(() => undefined)).catch((error: unknown) => {
      console.warn("[store] install progress sweep failed", error instanceof Error ? error.name : "UnknownError");
    });
  }, JOB_SWEEP_MS);
  sweeper.unref();

  function failureCode(error: unknown): StoreInstallFailureCode {
    if (error instanceof GalleryError && error.status === 503 && /busy/i.test(error.message)) return "busy";
    if (error instanceof StoreError && error.code === "busy") return "busy";
    // The platform's own answer that installs (or the Store) are off for this owner: not a fault.
    if (error instanceof StoreError && error.code === "paused") return "paused";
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
      // The job may have waited in the queue (or through a restart) since it was accepted: Matrix
      // may have been updated meanwhile. The gallery copies what the bundle holds under this name
      // now, while the grant and the org's answer are for the release saved with the plan. They
      // must be the same release with the same declared access, or the owner reviews again
      // (`changed`). Asked with every authorization, the last one included.
      const sameBundle = async () => {
        const bundled = bundledStarterListing((await options.gallery.list()).find(app => app.id === slug));
        const planned = starterRelease(listing);
        const current = bundled && starterRelease(bundled);
        if (current?.versionId !== planned.versionId || current.scopesDigest !== planned.scopesDigest) throw new StarterChangedError();
      };
      const allowed = options.authorizeStarter;
      const authorize = async () => { await allowed?.(listing); await sameBundle(); };
      await authorize();
      signal.throwIfAborted();
      // A journal for this app that waits for its commit result, or that this build cannot read
      // (a later build's, after a rollback), is the only record of an install nobody has decided.
      // Nothing of this install may replace it or change what it describes: `busy`, before the
      // unfinished copy is cleared, a table is created or a checkpoint is written. Asked with the
      // owner-file lock held, like every writer of a checkpoint.
      const refuseUndecidedJournal = async () => {
        if (isUndecidedCheckpoint(await readInstallCheckpoint(homePath, slug))) throw new StoreError("busy");
      };
      await withOwnerFileMutation(homePath, refuseUndecidedJournal);
      signal.throwIfAborted();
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
        // Again under the lock that writes this install's checkpoint: one may have appeared since.
        await refuseUndecidedJournal();
        const before = await readCapabilityGrant(homePath, slug);
        const previousRecord = await readRecordFile(installRecordPath(homePath, slug));
        signal.throwIfAborted();
        // With what this install is about to write, so a rollback at a later start undoes only that.
        await writeInstallCheckpoint(homePath, { slug, listingId: listing.id, startedAt: new Date(now()).toISOString(),
          replacing: false, previousGrant: before, previousRecord, trash: null, written: firstPartyInstallWrites(listing, skipped) });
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
      // Known before the wait for the lock, and asked a last time with the lock held.
      await authorize();
      signal.throwIfAborted();
      // With the lock held: when the publication gets it, and again once the copy is made, right
      // before the manifest that makes it visible (a pause or a revocation during the copy).
      const lastWord = () => authorizePublication(authorize, options.timing?.authorizeMs);
      const result = await options.gallery.install(slug, { authorize: lastWord, beforeVisible: lastWord });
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
      const errorCode = error instanceof StarterChangedError ? "changed" : tablesFailed ? "tables_failed" : failureCode(error);
      await transition(id, { state: "failed", errorCode, failedStep: Math.min(current.stepsDone, 3) });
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
      // Published, and the commit's result is unknown: not a failure and not a timeout. The job
      // waits (even when its deadline passed meanwhile) and is settled from the checkpoint.
      if (error instanceof StoreCommitPendingError) { await awaitCommit(id); return; }
      if (signal.aborted) return;
      const codes: StoreInstallFailureCode[] = ["download_failed", "verify_failed", "tables_failed", "grants_failed", "publish_failed"];
      const code = codes[Math.min(step, 4)]!;
      console.warn("[store] community install failed", code, error instanceof StoreError ? error.code : error instanceof Error ? error.name : "UnknownError");
      // A pause is the platform's answer, whichever step asked (the download or an org check).
      await transition(id, { state: "failed", errorCode: error instanceof StoreError && (error.code === "busy" || error.code === "conflict" || error.code === "paused") ? error.code : code, failedStep: Math.min(step, 4) });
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
          if (timedOut && !published && entry && !entry.awaitingCommit) await transition(id, stalled(entry.job));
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
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = undefined;
    await ready;
    await retrying;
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
    /** `source`: the Store entry point this install was started from. An install already running keeps the one it was started with. */
    async start(stored: StoredPlan, skipped: readonly string[], source?: StoreInstallSource): Promise<StoreInstallJob> {
      await ready;
      if (closed) throw new StoreError("busy");
      // A start is only accepted once the install switch answered "on": the saved installs that
      // waited for that answer go first, now.
      if (deferred.size > 0) await retryWaiting();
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
          ...(source ? { source } : {}),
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
    /**
     * Asks now for the commit result this app's publication waits for, for a caller that needs
     * the app settled (an uninstall, an Undo): the waiting job is settled and reported, or, for a
     * publication no job waits for (an update), its checkpoint is decided. Nothing happens for an
     * app without such a checkpoint. It never rejects; without an answer the checkpoint stays.
     */
    async decidePending(slug: string): Promise<void> {
      await ready;
      try {
        if (closed || !home || !(await readInstallCheckpoint(home, slug))?.checkpoint?.commit) return;
        const waiting = [...jobs.values()].filter(entry => entry.slug === slug && entry.awaitingCommit && !terminal(entry.job));
        for (const entry of waiting) await settleAwaitingCommit(entry, true);
        if (waiting.length > 0 || !options.decideCommit) return;
        const decide = () => options.decideCommit!(slug);
        await (options.mutateApp ? options.mutateApp(slug, decide) : decide());
      } catch (error) {
        console.warn("[store] pending publication not decided", error instanceof StoreError ? error.code : error instanceof Error ? error.name : "UnknownError");
      }
    },
    /**
     * For a publication that ran outside a job (an update): when it left a checkpoint that waits
     * for its commit result, the app is asked about again in the background until it is decided.
     * Nothing happens for an app without such a checkpoint. It never rejects.
     */
    async watchPending(slug: string): Promise<void> {
      await ready;
      await watchUndecidedApp(slug);
    },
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
