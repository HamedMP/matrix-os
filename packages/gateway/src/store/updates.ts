import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import { isFirstPartyListingId, STORE_LISTING_LOOKUP_MAX, STORE_UPDATES_PAGE_MAX, StoreError, type StoreListingRelease, type StoreUpdate, type StoreUpdatesPage } from "@matrix-os/contracts/store";
import { verifySignedArtifact, type StoreKeyring } from "./artifact-verify.js";
import { storeIncompatibility } from "./compatibility.js";
import { installCommunityApp, readCapabilityGrant, readInstallRecord as readRecord, replaceWithTrash, type CapabilityGrant, type InstallRecord, type StoreAppRegistry } from "./community-installer.js";
import { scanCommunityInstallBatches, type CommunityInstall } from "./community-installs.js";
import type { StorePlatformClient } from "./platform-client.js";
import { STAGING_SLOTS, readInstallCheckpoint, readInstallCheckpoints } from "./staging.js";
import { MAX_APP_MANIFEST_BYTES } from "../app-runtime/app-index.js";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";
import { resolveWithinHome } from "../path-security.js";

const UPDATE_CHECK_CONCURRENCY = 4;
const UPDATE_CHECK_TIMEOUT_MS = 10_000;

async function listFiles(dir: string, prefix = "", depth = 0, out: string[] = []): Promise<string[]> {
  if (depth > 16 || out.length > 2000) return out;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) await listFiles(join(dir, entry.name), rel, depth + 1, out);
    else out.push(rel);
  }
  return out;
}

/**
 * R-MY-5: an app is "edited" when any recorded file (including matrix.json) changed or is missing,
 * or when the owner added a file. Edited apps are never overwritten.
 */
export async function isEdited(homePath: string, slug: string, record: InstallRecord, signal?: AbortSignal): Promise<boolean> {
  const present = await listFiles(join(homePath, "apps", slug));
  if (present.some(path => !(path in record.files))) return true;
  for (const [path, sha] of Object.entries(record.files)) {
    try {
      const bytes = await readFile(join(homePath, "apps", slug, path), { signal });
      if (createHash("sha256").update(bytes).digest("hex") !== sha) return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
      throw error;
    }
  }
  return false;
}

/** The `service.action` pairs of the app's live grant; an app with no entry has none. */
function liveAccess(grant: CapabilityGrant | null): Set<string> {
  return new Set(Object.entries(grant?.services ?? {}).flatMap(([service, actions]) => actions.map(action => `${service}.${action}`)));
}

/**
 * The access a version declares that the app does not have now. It is measured against the live
 * grant (system/app-capabilities.json), never against what an earlier install was given, so access
 * the owner revoked since then counts as new and is asked for again.
 */
function newAccess(live: CapabilityGrant | null, next: readonly { id: string; actions: readonly string[] }[]): string[] {
  const has = liveAccess(live);
  return next.flatMap(c => c.actions.map(a => `${c.id}.${a}`)).filter(x => !has.has(x));
}

/** The version an install record's text names; null when there is none or it does not name one. */
function recordedVersionNumber(recordText: string | null): string | null {
  if (recordText === null) return null;
  try { return z.object({ version: z.string().min(1).max(16) }).safeParse(JSON.parse(recordText)).data?.version ?? null; }
  catch (error) { if (error instanceof SyntaxError) return null; throw error; }
}

/** The name in the manifest of an app an update moved to Trash; null when it cannot be read there. */
async function trashedAppName(homePath: string, trashPath: string | undefined): Promise<string | null> {
  const path = trashPath ? resolveWithinHome(homePath, `${trashPath}/matrix.json`) : null;
  if (!path) return null;
  try {
    const manifest = await readBoundedJsonFileWithIdentity(path, MAX_APP_MANIFEST_BYTES);
    return z.object({ name: z.string().min(1).max(80) }).safeParse(manifest?.value).data?.name ?? null;
  } catch (error) {
    // Only the row's label depends on it: the slug is shown instead.
    console.warn("[store] trashed app manifest not read", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/** Bound concurrent Store mutations and release each slug when its operation settles. */
export function createStoreAppMutationGuard() {
  const active = new Set<string>();
  return async <T>(slug: string, operation: () => Promise<T>): Promise<T> => {
    if (active.has(slug) || active.size >= STAGING_SLOTS) throw new StoreError("busy");
    active.add(slug);
    try { return await operation(); }
    finally { active.delete(slug); }
  };
}

/** Updates (R-MY-1, R-MY-5): compares each Store-installed community app with its live version. */
export function createStoreUpdates(options: {
  homePath: string; platform: StorePlatformClient | null; keyring: () => Promise<StoreKeyring>; tables?: StoreAppRegistry | null;
  /** This computer's Matrix version: a release that needs a newer one is offered as such and never installed (R-ER-4). */
  computer: { version: string };
  /**
   * The org gate for one release (R-OR-3, R-OR-5): rejects unless the owner's organization allows
   * this release on this computer. An update is asked about like an install, because the new
   * release can declare more than the one the org let in. Absent: no gate (no platform org).
   */
  authorize?: (listingId: string, versionId: string) => Promise<void>;
}) {
  async function applyUpdate(slug: string, allowNewAccess: boolean, expectedVersion?: string, approvedAccess: readonly string[] = []): Promise<{ version: string }> {
    if (!options.platform?.artifact) throw new StoreError("unavailable");
    // A checkpoint still there (the caller has just asked for its decision) is an earlier
    // publication of this app that nobody could decide, or a rollback that has not finished. The
    // install record may already name the version it published, and recovery can still take that
    // version back: until it is decided the answer is `busy`, never "already up to date".
    if (await readInstallCheckpoint(options.homePath, slug)) throw new StoreError("busy");
    const record = await readRecord(options.homePath, slug);
    // A Made by Matrix app has a record too, and no Store update: it ships with Matrix.
    if (!record || isFirstPartyListingId(record.listingId)) throw new StoreError("not_found");
    const requireInstalledVersion = async (): Promise<void> => {
      const current = await readRecord(options.homePath, slug);
      if (current?.listingId !== record.listingId || current.versionId !== record.versionId) throw new StoreError("conflict");
      try {
        if (await isEdited(options.homePath, slug, record)) throw new StoreError("conflict");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new StoreError("conflict");
        throw error;
      }
    };
    await requireInstalledVersion();
    const signed = await options.platform.artifact(record.listingId);
    if (signed.listingId !== record.listingId) throw new StoreError("conflict");
    if (signed.versionId === record.versionId) {
      await requireInstalledVersion();
      return { version: record.version };
    }
    // A release other than the one the owner reviewed asks again (the page refreshes what it shows).
    if (expectedVersion && signed.version !== expectedVersion) throw new StoreError("approval_required");
    // The minimum served with this exact release, checked before anything is staged or replaced:
    // a working app is never swapped for a version this computer cannot run.
    if (storeIncompatibility(options.computer, signed.minMatrixVersion)) throw new StoreError("incompatible");
    const { files, manifest } = verifySignedArtifact(signed, await options.keyring());
    // The org answers for this exact release before anything is staged, migrated or replaced, and
    // once more right before the new version is published (`authorize` below): the member's own
    // consent is not the org's, and an approval can be revoked while the update runs.
    const authorize = options.authorize ? () => options.authorize!(signed.listingId, signed.versionId) : undefined;
    await authorize?.();
    const approved = new Set(allowNewAccess ? approvedAccess : []);
    await installCommunityApp({
      ...(authorize ? { authorize } : {}),
      // Its own staging folder for every attempt: never a name another attempt could have.
      homePath: options.homePath, signed: { ...signed, slug }, files, manifest, skipped: [], jobId: `update-${slug}-${randomUUID()}`,
      // The new version's tables and columns exist before the old app is replaced.
      tables: options.tables,
      // Decided under the owner-file lock, against the grant as it is now, before anything moves.
      decideGrant: live => {
        const has = liveAccess(live);
        if (newAccess(live, signed.capabilities).some(access => !approved.has(access))) throw new StoreError("approval_required");
        return signed.capabilities.map(c => ({ ...c, actions: c.actions.filter(a => has.has(`${c.id}.${a}`) || approved.has(`${c.id}.${a}`)) }));
      },
      checkReplacement: requireInstalledVersion,
      replaceExisting: replaceWithTrash(options.homePath, slug),
    });
    return { version: signed.version };
  }

  return {
    /**
     * `pendingWithoutRelease` (the default): an app whose update is not settled keeps its
     * `pending` row when the catalog gave no release for it. Rows of that kind did not exist for
     * the first client shape, which is asked for with `false` (client-shape.ts).
     */
    async list({ pendingWithoutRelease = true }: { pendingWithoutRelease?: boolean } = {}): Promise<StoreUpdatesPage> {
      const { homePath, platform } = options;
      const controller = new AbortController();
      const { signal } = controller;
      const deadline = Promise.withResolvers<never>();
      const timer = setTimeout(() => {
        const error = new StoreError("unavailable");
        deadline.reject(error);
        controller.abort(error);
      }, UPDATE_CHECK_TIMEOUT_MS).unref();

      /**
       * One request to the platform for the batch's live releases, never one public listing read
       * per app (that runs into the catalog's rate limit). A batch the platform refuses or fails
       * is `null`: its apps are not known to be up to date, and other batches are still reported.
       */
      async function liveReleases(lookup: NonNullable<StorePlatformClient["lookup"]>, apps: CommunityInstall[]): Promise<Map<string, StoreListingRelease> | null> {
        try {
          return new Map((await lookup(apps.map(app => app.listingId), signal)).map(release => [release.id, release]));
        } catch (error) {
          // The shared deadline fails the whole check; so does anything that is not a Store answer.
          signal.throwIfAborted();
          if (!(error instanceof StoreError)) throw error;
          console.warn("[store] update check batch failed", error.code);
          return null;
        }
      }

      async function checkBatch(lookup: NonNullable<StorePlatformClient["lookup"]>, apps: CommunityInstall[]): Promise<{ updates: StoreUpdate[]; unchecked: number }> {
        // null: the platform did not answer for this batch. Its apps are counted as unchecked, and
        // only what this computer knows by itself is reported for them (undecidedWithoutRelease).
        const releases = await liveReleases(lookup, apps);
        signal.throwIfAborted();
        if (!releases && !pendingWithoutRelease) return { updates: [], unchecked: apps.length };
        const updates: Array<StoreUpdate | undefined> = new Array(apps.length);
        let cursor = 0;
        /**
         * The row of an app the catalog gave no release for (not live and public any more, or the
         * lookup failed) whose update on this computer is not settled. That update already
         * happened here, so the row does not depend on what the catalog says now: it is built
         * from the checkpoint and the install record alone, and stays until the checkpoint is
         * decided. undefined: nothing undecided, so no row (there is no release to offer).
         */
        async function undecidedWithoutRelease(app: CommunityInstall): Promise<StoreUpdate | undefined> {
          const saved = await readInstallCheckpoint(homePath, app.slug);
          signal.throwIfAborted();
          // The same rule as below: an update's checkpoint, or one this build cannot read.
          if (saved === null || (saved.checkpoint && !saved.checkpoint.replacing)) return undefined;
          const record = await readRecord(homePath, app.slug);
          signal.throwIfAborted();
          if (!record) return undefined;
          return {
            // The version the update put (or was putting) in place, and the one it replaced.
            slug: app.slug, name: app.name, toVersion: record.version,
            fromVersion: (saved.checkpoint ? recordedVersionNumber(saved.checkpoint.previousRecord) : null) ?? record.version,
            edited: await isEdited(homePath, app.slug, record, signal),
            // Without the release nobody knows what it declares; nothing can be started from this row.
            newAccess: [],
            pending: true,
          };
        }
        async function worker(): Promise<void> {
          while (!signal.aborted && cursor < apps.length) {
            const index = cursor++;
            const app = apps[index]!;
            // No entry: the listing is not live and public any more, so there is no release to offer.
            const release = releases?.get(app.listingId);
            if (!release) {
              if (pendingWithoutRelease) updates[index] = await undecidedWithoutRelease(app);
              continue;
            }
            const record = await readRecord(homePath, app.slug);
            signal.throwIfAborted();
            if (!record) continue;
            // A checkpoint: the app's last install or update is not settled. An update's (or one
            // this build cannot read) may already have put the new version in the record, and
            // recovery can still take it back: the versions being equal is not "up to date" then.
            // The row stays, marked, until the checkpoint is decided.
            const saved = await readInstallCheckpoint(homePath, app.slug);
            signal.throwIfAborted();
            const undecidedUpdate = saved !== null && (saved.checkpoint ? saved.checkpoint.replacing : true);
            if (release.version === record.version && !undecidedUpdate) continue;
            const incompatible = storeIncompatibility(options.computer, release.minMatrixVersion);
            updates[index] = {
              slug: app.slug, name: app.name, toVersion: release.version,
              // The version the update is replacing, while it can still come back.
              fromVersion: (saved?.checkpoint?.replacing ? recordedVersionNumber(saved.checkpoint.previousRecord) : null) ?? record.version,
              edited: await isEdited(homePath, app.slug, record, signal),
              newAccess: newAccess(await readCapabilityGrant(homePath, app.slug), release.worksWith),
              ...(incompatible ? { incompatible } : {}),
              ...(saved ? { pending: true as const } : {}),
            };
          }
        }
        await Promise.all(Array.from({ length: Math.min(UPDATE_CHECK_CONCURRENCY, apps.length) }, worker));
        signal.throwIfAborted();
        return { updates: updates.filter(item => item !== undefined), unchecked: releases ? 0 : apps.length };
      }

      /**
       * The apps whose update is not settled, by their checkpoints (an update's, or one this
       * build cannot read), read before the apps folder is scanned. An update has its previous
       * app in Trash before the new one is renamed into place, so for that time the scan does
       * not find the app at all: whatever is still here after the scan gets its row from
       * updateOutOfPlace. Bounded by what one pass over the checkpoints returns (100).
       */
      async function undecidedUpdates(): Promise<Set<string>> {
        const slugs = new Set<string>();
        if (!pendingWithoutRelease) return slugs;
        try {
          for (const saved of await readInstallCheckpoints(homePath)) if (!saved.checkpoint || saved.checkpoint.replacing) slugs.add(saved.slug);
        } catch (error) {
          signal.throwIfAborted();
          // The rows of the apps that are in place are still reported.
          console.warn("[store] pending updates not listed", error instanceof StoreError ? error.code : error instanceof Error ? error.name : "UnknownError");
        }
        return slugs;
      }

      /** The row of an update that has no app folder right now: from its checkpoint and install record alone. */
      async function updateOutOfPlace(slug: string): Promise<StoreUpdate | undefined> {
        // Read again: it may have been decided while the apps were scanned.
        const saved = await readInstallCheckpoint(homePath, slug);
        signal.throwIfAborted();
        if (saved === null || (saved.checkpoint && !saved.checkpoint.replacing)) return undefined;
        const record = await readRecord(homePath, slug);
        signal.throwIfAborted();
        // A Made by Matrix app has a record too, and no Store update.
        if (!record || isFirstPartyListingId(record.listingId)) return undefined;
        return {
          // The record names the new version once the update wrote it, the previous one before.
          slug, name: await trashedAppName(homePath, saved.checkpoint?.trash?.trashPath) ?? slug, toVersion: record.version,
          fromVersion: (saved.checkpoint ? recordedVersionNumber(saved.checkpoint.previousRecord) : null) ?? record.version,
          // No folder to compare with the record, and nothing can be started from this row.
          edited: false, newAccess: [], pending: true,
        };
      }

      async function checkAll(): Promise<StoreUpdatesPage> {
        const items: StoreUpdate[] = [];
        let incomplete = false;
        let unchecked = 0;
        const outOfPlace = await undecidedUpdates();
        signal.throwIfAborted();
        for await (const batch of scanCommunityInstallBatches(homePath, signal)) {
          signal.throwIfAborted();
          for (const app of batch) outOfPlace.delete(app.slug);
          if (!platform?.lookup) throw new StoreError("unavailable");
          const lookup = platform.lookup.bind(platform);
          for (let start = 0; start < batch.length; start += STORE_LISTING_LOOKUP_MAX) {
            const checked = await checkBatch(lookup, batch.slice(start, start + STORE_LISTING_LOOKUP_MAX));
            items.push(...checked.updates);
            unchecked += checked.unchecked;
          }
          items.sort((a, b) => a.slug.localeCompare(b.slug));
          if (items.length > STORE_UPDATES_PAGE_MAX) {
            items.length = STORE_UPDATES_PAGE_MAX;
            incomplete = true;
          }
        }
        signal.throwIfAborted();
        for (const slug of outOfPlace) {
          const row = await updateOutOfPlace(slug);
          if (row) items.push(row);
        }
        if (outOfPlace.size > 0) {
          items.sort((a, b) => a.slug.localeCompare(b.slug));
          if (items.length > STORE_UPDATES_PAGE_MAX) {
            items.length = STORE_UPDATES_PAGE_MAX;
            incomplete = true;
          }
        }
        return { items, ...(incomplete ? { incomplete: true as const } : {}), ...(unchecked > 0 ? { unchecked } : {}) };
      }

      try { return await Promise.race([checkAll(), deadline.promise]); }
      finally { clearTimeout(timer); controller.abort(); }
    },
    /**
     * Installs the live version; an edited app is refused. The new grant is the live grant narrowed
     * to what the new version declares, plus the added access the owner approved. Added access
     * needs `allowNewAccess` and `approvedAccess` naming every added action (the `newAccess` the
     * owner was shown), so an update never restores access the owner revoked without asking.
     */
    update: applyUpdate,
  };
}
