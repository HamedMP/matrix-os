import { randomUUID } from "node:crypto";
import { StoreError, type StoreInstallFailureCode, type StoreInstallJob } from "@matrix-os/contracts/store";
import type { AppGalleryService } from "../app-gallery/service.js";
import { GalleryError } from "../app-gallery/filesystem.js";
import type { StoredPlan } from "./install-plan.js";
import type { StoreSignedArtifact } from "@matrix-os/contracts/store";
import { verifySignedArtifact, type StoreKeyring } from "./artifact-verify.js";
import { assertSlugNotHeldByAnotherListing, installCommunityApp, pathExists, provisionStoreAppTables, readCapabilityGrant, restoreCapabilityGrant, restoreCapabilityGrantIfUnchanged, writeCapabilityGrants, writeFirstPartyInstallRecord, type StoreAppRegistry } from "./community-installer.js";
import { isGalleryInstall } from "./installed.js";
import { resolveWithinHome } from "../path-security.js";
import { withOwnerFileMutation } from "../owner-file-mutations.js";
// From the contracts, not the gallery service: that module resolves bundled files when it loads.
import { GALLERY_APP_TABLES } from "@matrix-os/contracts/app-gallery";

export const MAX_RUNNING_INSTALLS = 2;
export const MAX_QUEUED_INSTALLS = 8;
const MAX_RETAINED_JOBS = 64;

/**
 * The install job runner: the only writer of job state, every write revision-checked
 * (`transition` refuses a stale base). A second start for the same listing and version
 * attaches to the running job (R-IN-10). Runs at most 2 at once with 8 queued.
 *
 * swarm-stub: jobs live in a bounded in-memory map until the owner-Postgres
 * `store_install_jobs` table lands with community installs (S-A5); the installed app itself
 * stays the source of truth. A gateway restart forgets every job:
 * - A queued job that had not started is dropped. Nothing was changed, and the owner starts the
 *   install again (close() also empties the queue at shutdown).
 * - A job that was running stops where it was. Its private staging is swept, and the checkpoint
 *   it wrote before changing anything lets the next start put the app, its grant and its record
 *   back (reconcileInterruptedInstalls). A finished job's result is simply the installed app.
 */
function actionSet(caps: readonly { id: string; actions: readonly string[] }[]): string {
  return caps.flatMap(c => c.actions.map(a => `${c.id}.${a}`)).sort().join(",");
}

/** The downloaded version and its declared access must be the ones the owner saw in the plan. */
export function matchesPlan(signed: StoreSignedArtifact, stored: StoredPlan): boolean {
  return signed.version === stored.listing.version && actionSet(signed.capabilities) === actionSet(stored.listing.worksWith);
}

export interface CommunityInstallDeps {
  homePath: string;
  download(listingId: string): Promise<StoreSignedArtifact>;
  keyring(): Promise<StoreKeyring>;
}

/**
 * `homePath` is where first-party grants are written; without it a first-party install fails.
 * `tables` is the owner database's app registry: an app's tables are created through it before
 * the app is published, and the "tables" progress line is reported only after that succeeded.
 */
export function createStoreInstallJobs(options: { gallery: AppGalleryService; homePath?: string; community?: CommunityInstallDeps; tables?: StoreAppRegistry | null; now?: () => number; onChange?: (job: StoreInstallJob) => void; onInstalled?: (job: StoreInstallJob) => void }) {
  const now = options.now ?? Date.now;
  const jobs = new Map<string, StoreInstallJob>();
  const queue: { id: string; stored: StoredPlan; skipped: readonly string[] }[] = [];
  let running = 0;
  let closed = false;

  function transition(id: string, baseRevision: number, patch: Partial<StoreInstallJob>): StoreInstallJob {
    const current = jobs.get(id);
    if (!current || current.revision !== baseRevision) throw new StoreError("conflict");
    const next = { ...current, ...patch, revision: current.revision + 1, updatedAt: new Date(now()).toISOString() };
    jobs.set(id, next);
    options.onChange?.(next);
    return next;
  }

  function evictFinished(): void {
    if (jobs.size <= MAX_RETAINED_JOBS) return;
    for (const [id, job] of jobs) {
      if (jobs.size <= MAX_RETAINED_JOBS) break;
      if (job.state === "installed" || job.state === "failed") jobs.delete(id);
    }
  }

  function failureCode(error: unknown): StoreInstallFailureCode {
    if (error instanceof GalleryError && error.status === 503 && /busy/i.test(error.message)) return "busy";
    if (error instanceof StoreError && error.code === "busy") return "busy";
    // The slug is taken (an app folder, or another listing's kept data): retrying cannot help.
    if (error instanceof StoreError && error.code === "conflict") return "conflict";
    return "publish_failed";
  }

  async function runFirstParty(id: string, stored: StoredPlan, skipped: readonly string[]): Promise<void> {
    let job = jobs.get(id)!;
    job = transition(id, job.revision, { state: "staging", stepsDone: 1 });
    const slug = stored.listing.slug;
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
      const alreadyInstalled = async () => {
        await assertSlugNotHeldByAnotherListing(homePath, slug, stored.listing.id);
        if (!await pathExists(target)) return false;
        if (!await isGalleryInstall(homePath, slug, launchPath)) throw new StoreError("conflict");
        return true;
      };
      const finish = (path: string) => {
        if (closed) return;
        const done = transition(id, jobs.get(id)!.revision, { state: "installed", stepsDone: 4, launchPath: path });
        options.onInstalled?.(done);
      };
      if (await withOwnerFileMutation(homePath, alreadyInstalled)) { finish(launchPath); return; }
      job = transition(id, jobs.get(id)!.revision, { state: "tables", stepsDone: 1 });
      try { await provisionStoreAppTables(options.tables, { slug, name: stored.listing.name, version: stored.listing.version, manifest: { storage: { tables: GALLERY_APP_TABLES } } }); }
      catch (error) { tablesFailed = true; throw error; }
      job = transition(id, jobs.get(id)!.revision, { state: "grants", stepsDone: 2 });
      // The same owner-file lock as community installs and the File API: no lost policy writes.
      const undo = await withOwnerFileMutation(homePath, async () => {
        if (await alreadyInstalled()) return null;
        const before = await readCapabilityGrant(homePath, slug);
        const written = await writeCapabilityGrants(homePath, slug, stored.listing.worksWith, skipped);
        // The install record, like a community install's: from now on this slug (and the data
        // kept under it after an uninstall) is this listing's, and no other listing installs here.
        const skip = new Set(skipped);
        let restoreRecord: () => Promise<void>;
        try { restoreRecord = await writeFirstPartyInstallRecord(homePath, slug, stored.listing, stored.listing.worksWith.filter(service => !skip.has(service.id))); }
        catch (error) {
          await restoreCapabilityGrant(homePath, slug, before).catch((restoreError: unknown) => console.warn("[store] grant rollback failed", restoreError instanceof Error ? restoreError.name : "UnknownError"));
          throw error;
        }
        // The undo runs under a later hold of the lock, after the gallery install. A grant the owner
        // set in between (a revocation, say) is newer than `before`: it is kept, never overwritten.
        return async () => {
          try {
            if (!await restoreCapabilityGrantIfUnchanged(homePath, slug, written, before)) console.warn("[store] grant changed during the install; the owner's grant is kept");
          } finally { await restoreRecord(); }
        };
      });
      if (!undo) { finish(launchPath); return; }
      // Named for the grant; it puts the install record back as well.
      restoreGrant = () => withOwnerFileMutation(homePath, undo);
      // R-IN-9a: bundled listings keep the existing gallery installer (atomic: staged privately, published last).
      job = transition(id, jobs.get(id)!.revision, { state: "publishing", stepsDone: 3 });
      const result = await options.gallery.install(slug);
      // The app was already there, so nothing was installed: what the owner set for it (a
      // revocation included) and its install record stay exactly as they were.
      if (result.status === "already_installed") await restoreGrant();
      restoreGrant = null;
      finish(result.path);
    } catch (error) {
      if (restoreGrant) await restoreGrant().catch((restoreError: unknown) => console.warn("[store] grant rollback failed", restoreError instanceof Error ? restoreError.name : "UnknownError"));
      if (closed) return;
      console.warn("[store] first-party install failed", error instanceof Error ? error.name : "UnknownError");
      const current = jobs.get(id)!;
      transition(id, current.revision, { state: "failed", errorCode: tablesFailed ? "tables_failed" : failureCode(error), failedStep: Math.min(current.stepsDone, 3) });
    }
  }

  /** R-IN-9b: download, verify, stage, grants, publish; any failure leaves no visible app. */
  async function runCommunity(id: string, stored: StoredPlan, skipped: readonly string[]): Promise<void> {
    const community = options.community;
    let step = 0;
    const advance = (state: StoreInstallJob["state"], stepsDone: number) => { if (closed) return; step = stepsDone; const job = jobs.get(id)!; transition(id, job.revision, { state, stepsDone }); };
    try {
      if (!community) throw new StoreError("unavailable");
      advance("downloading", 0);
      const signed = await community.download(stored.listing.id);
      if (closed) return;
      // The owner approved this version and these permissions; a newer live version needs a fresh plan.
      if (!matchesPlan(signed, stored)) {
        const job = jobs.get(id)!;
        transition(id, job.revision, { state: "failed", errorCode: "changed", failedStep: 0 });
        return;
      }
      advance("verifying", 1);
      const { files, manifest } = verifySignedArtifact(signed, await community.keyring());
      advance("staging", 2);
      const result = await installCommunityApp({
        homePath: community.homePath, signed, files, manifest, skipped, jobId: id, tables: options.tables,
        // A line counts as done only after its work happened: "tables" is the third line.
        onProgress: phase => { if (phase === "staged") advance("tables", 2); if (phase === "tables") advance("grants", 3); if (phase === "grants") advance("publishing", 4); },
      });
      if (closed) return;
      const job = jobs.get(id)!;
      const done = transition(id, job.revision, { state: "installed", stepsDone: 5, launchPath: result.path });
      options.onInstalled?.(done);
    } catch (error) {
      if (closed) return;
      const codes: StoreInstallFailureCode[] = ["download_failed", "verify_failed", "tables_failed", "grants_failed", "publish_failed"];
      const code = codes[Math.min(step, 4)]!;
      console.warn("[store] community install failed", code, error instanceof StoreError ? error.code : error instanceof Error ? error.name : "UnknownError");
      const current = jobs.get(id)!;
      transition(id, current.revision, { state: "failed", errorCode: error instanceof StoreError && (error.code === "busy" || error.code === "conflict") ? error.code : code, failedStep: Math.min(step, 4) });
    }
  }

  function pump(): void {
    while (!closed && running < MAX_RUNNING_INSTALLS && queue.length > 0) {
      const next = queue.shift()!;
      running += 1;
      const work = next.stored.listing.firstParty ? runFirstParty(next.id, next.stored, next.skipped) : runCommunity(next.id, next.stored, next.skipped);
      void work.finally(() => { running -= 1; pump(); });
    }
  }

  return {
    start(stored: StoredPlan, skipped: readonly string[]): StoreInstallJob {
      if (closed) throw new StoreError("busy");
      if (!stored.listing.firstParty && !options.community) throw new StoreError("unavailable");
      for (const job of jobs.values()) {
        if (job.listingId === stored.listing.id && job.version === stored.listing.version && job.state !== "installed" && job.state !== "failed") return job;
      }
      if (queue.length >= MAX_QUEUED_INSTALLS) throw new StoreError("busy");
      const skippedSet = new Set(skipped);
      const job: StoreInstallJob = {
        id: randomUUID(), listingId: stored.listing.id, name: stored.listing.name, version: stored.listing.version,
        firstParty: stored.listing.firstParty, state: "planned", stepsDone: 0, errorCode: null, failedStep: null, launchPath: null,
        limitedBy: stored.listing.worksWith.filter(s => !s.optional && skippedSet.has(s.id)).map(s => s.id),
        revision: 1, updatedAt: new Date(now()).toISOString(),
      };
      jobs.set(job.id, job);
      evictFinished();
      queue.push({ id: job.id, stored, skipped });
      pump();
      return jobs.get(job.id)!;
    },
    get(id: string): StoreInstallJob | undefined { return jobs.get(id); },
    /** Shutdown: accept nothing new and never write after close. */
    close(): void { closed = true; queue.length = 0; },
  };
}

export type StoreInstallJobs = ReturnType<typeof createStoreInstallJobs>;
