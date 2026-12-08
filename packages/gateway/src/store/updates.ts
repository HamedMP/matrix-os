import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { isFirstPartyListingId, StoreError } from "@matrix-os/contracts/store";
import { verifySignedArtifact, type StoreKeyring } from "./artifact-verify.js";
import { installCommunityApp, readCapabilityGrant, readInstallRecord as readRecord, replaceWithTrash, type CapabilityGrant, type InstallRecord, type StoreAppRegistry } from "./community-installer.js";
import { listCommunityInstalls } from "./community-installs.js";
import type { StorePlatformClient } from "./platform-client.js";
import { STAGING_SLOTS } from "./staging.js";

export interface StoreUpdateInfo { slug: string; name: string; fromVersion: string; toVersion: string; edited: boolean; newAccess: string[] }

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
export async function isEdited(homePath: string, slug: string, record: InstallRecord): Promise<boolean> {
  const present = await listFiles(join(homePath, "apps", slug));
  if (present.some(path => !(path in record.files))) return true;
  for (const [path, sha] of Object.entries(record.files)) {
    try {
      const bytes = await readFile(join(homePath, "apps", slug, path));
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

/** Updates (R-MY-1, R-MY-5): compares each Store-installed community app with its live version. */
export function createStoreUpdates(options: { homePath: string; platform: StorePlatformClient | null; keyring: () => Promise<StoreKeyring>; tables?: StoreAppRegistry | null }) {
  /**
   * The apps an update is running for right now. One update per app at a time: a second request
   * for the same app is `busy` before it reads, downloads or stages anything, so two updates of
   * one app never both reach publication. An entry leaves when its update settles, and there are
   * never more than STAGING_SLOTS (an update past that could not stage anyway).
   */
  const updating = new Set<string>();

  async function applyUpdate(slug: string, allowNewAccess: boolean, expectedVersion: string | undefined, approvedAccess: readonly string[]): Promise<{ version: string }> {
    if (!options.platform?.artifact) throw new StoreError("unavailable");
    const record = await readRecord(options.homePath, slug);
    // A Made by Matrix app has a record too, and no Store update: it ships with Matrix.
    if (!record || isFirstPartyListingId(record.listingId)) throw new StoreError("not_found");
    if (await isEdited(options.homePath, slug, record)) throw new StoreError("conflict");
    const signed = await options.platform.artifact(record.listingId);
    if (signed.versionId === record.versionId) return { version: record.version };
    // A release other than the one the owner reviewed asks again (the page refreshes what it shows).
    if (expectedVersion && signed.version !== expectedVersion) throw new StoreError("approval_required");
    const { files, manifest } = verifySignedArtifact(signed, await options.keyring());
    const approved = new Set(allowNewAccess ? approvedAccess : []);
    await installCommunityApp({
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
      replaceExisting: async target => {
        // Re-checked under the write lock: an edit saved while the download ran is never replaced.
        if (await isEdited(options.homePath, slug, record)) throw new StoreError("conflict");
        return replaceWithTrash(options.homePath, slug)(target);
      },
    });
    return { version: signed.version };
  }

  return {
    async list(): Promise<StoreUpdateInfo[]> {
      if (!options.platform) return [];
      const updates: StoreUpdateInfo[] = [];
      for (const app of (await listCommunityInstalls(options.homePath)).slice(0, 50)) {
        const record = await readRecord(options.homePath, app.slug);
        if (!record) continue;
        let listing;
        try { listing = await options.platform.listing(app.listingId); }
        catch (error) { if (error instanceof StoreError) continue; throw error; }
        if (!listing || listing.version === record.version) continue;
        updates.push({
          slug: app.slug, name: app.name, fromVersion: record.version, toVersion: listing.version,
          edited: await isEdited(options.homePath, app.slug, record),
          // Exactly what approving this update would add to the app's live grant.
          newAccess: newAccess(await readCapabilityGrant(options.homePath, app.slug), listing.worksWith),
        });
      }
      return updates;
    },
    /**
     * Installs the live version; an edited app is refused. The new grant is the live grant narrowed
     * to what the new version declares, plus the added access the owner approved. Added access
     * needs `allowNewAccess` and `approvedAccess` naming every added action (the `newAccess` the
     * owner was shown), so an update never restores access the owner revoked without asking.
     * While an update of an app runs, another update of the same app is refused (`busy`).
     */
    async update(slug: string, allowNewAccess: boolean, expectedVersion?: string, approvedAccess: readonly string[] = []): Promise<{ version: string }> {
      if (updating.has(slug) || updating.size >= STAGING_SLOTS) throw new StoreError("busy");
      updating.add(slug);
      try { return await applyUpdate(slug, allowNewAccess, expectedVersion, approvedAccess); }
      finally { updating.delete(slug); }
    },
  };
}
