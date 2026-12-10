import { z } from "zod/v4";
import { firstPartyListingFromGalleryApp, StoreError, StoreWorksWithSchema, STORE_UNDO_MS, type StoreInstalledApp, type StoreUninstallResult, type StoreWorksWith } from "@matrix-os/contracts/store";
import { hasInstallRecord, readInstallRecord, retireCapabilityGrant, reviveCapabilityGrant, writeFirstPartyInstallRecord } from "./community-installer.js";
import { removeUninstallJournal, replayInterruptedUninstalls, writeUninstallJournal } from "./uninstall-journal.js";
import { withOwnerFileMutation } from "../owner-file-mutations.js";
import type { AppGalleryService } from "../app-gallery/service.js";
import { fileDelete, trashList, trashRestore } from "../trash.js";
import { FIRST_PARTY_PUBLISHED_AT } from "./catalog-service.js";
import { listCommunityInstalls } from "./community-installs.js";
import { quarantinedListings } from "./kill-list.js";
import { appCapabilityActionAllowed, readAppCapabilityAccess } from "../app-capabilities/policy.js";
import { isGalleryInstall } from "./gallery-provenance.js";
import { isUndecidedCheckpoint, readInstallCheckpoint } from "./staging.js";

export { isGalleryInstall } from "./gallery-provenance.js";

const WorksWithListSchema = z.array(StoreWorksWithSchema).max(8);

/**
 * The integrations a community app's installed version declared, from its install record: all of
 * them, whether granted, skipped or revoked since, so My apps can show each one's state and the
 * Limited badge. A record written before declared access was kept falls back to what was granted.
 * A record for another listing or version, an unreadable one, or one whose entries are not valid
 * integrations gives none: nothing is shown that the record does not vouch for.
 */
async function declaredIntegrations(homePath: string, app: { slug: string; listingId: string; versionId: string }): Promise<StoreWorksWith[]> {
  const record = await readInstallRecord(homePath, app.slug);
  if (!record || record.listingId !== app.listingId || record.versionId !== app.versionId) return [];
  return WorksWithListSchema.safeParse(record.declared ?? record.capabilities).data ?? [];
}

/**
 * My apps (R-MY-1..4). The computer's manifests are the source of truth (R-MY-3): the list is the
 * gallery's live install state, never a stored copy. Uninstall moves only a Store-installed app's
 * folder to Trash (its data stays); Undo restores it with the Trash entry's id.
 */
export function createStoreInstalled(options: {
  homePath: string; gallery: AppGalleryService; now?: () => number;
  /** After an uninstall moved the app out, and after an Undo put a Store app back (for the platform's install record). */
  onUninstalled?: (app: { slug: string; listingId: string }) => void | Promise<void>;
  onRestored?: (app: { slug: string; listingId: string }) => void | Promise<void>;
}) {
  const now = options.now ?? Date.now;
  async function list(): Promise<StoreInstalledApp[]> {
    const apps = await options.gallery.list();
    const community: StoreInstalledApp[] = [];
    for (const app of await listCommunityInstalls(options.homePath)) {
      community.push({
        slug: app.slug, listingId: app.listingId, name: app.name, version: app.version, creator: { kind: "person", name: "Community" },
        icon: { type: "system", slug: "app" }, worksWith: await declaredIntegrations(options.homePath, app), launchPath: app.path, firstParty: false,
      });
    }
    const verified: typeof apps = [];
    for (const app of apps) if (app.installed && await isGalleryInstall(options.homePath, app.id, app.launchPath)) verified.push(app);
    const killed = await quarantinedListings(options.homePath);
    const installed: StoreInstalledApp[] = [...community, ...verified.map(app => {
      const listing = firstPartyListingFromGalleryApp(app, FIRST_PARTY_PUBLISHED_AT);
      return {
        slug: app.id, listingId: listing.id, name: app.installedName ?? app.name, version: listing.version, creator: listing.creator,
        icon: listing.icon, worksWith: listing.worksWith, launchPath: app.launchPath!, firstParty: true,
      };
    })];
    for (const app of installed) {
      if (killed.has(app.listingId)) app.quarantined = true;
      // A checkpoint for the app (readable or not): its last install or update may still be
      // taken back, so its being here is not yet an answer about that install.
      if (await readInstallCheckpoint(options.homePath, app.slug)) app.pendingPublication = true;
      const access = app.worksWith.some(service => service.actions.length > 0)
        ? await readAppCapabilityAccess(options.homePath, app.slug)
        : null;
      app.integrationGrants = app.worksWith.map(service => ({
        id: service.id,
        granted: service.actions.every(action => appCapabilityActionAllowed(access, service.id, action)),
      }));
    }
    return installed;
  }
  /**
   * An app whose publication still waits for its commit result (its checkpoint has a commit
   * marker) may yet be taken back, with its grant and record put back as they were. An uninstall
   * or an Undo in between would be overwritten by that, or leave it nothing consistent to restore,
   * so both answer `busy` until the publication is decided (seconds, unless the owner database is
   * away). Asked with the owner-file lock held: the decision removes the checkpoint under it.
   */
  async function refuseWhilePublicationPending(slug: string): Promise<void> {
    if (isUndecidedCheckpoint(await readInstallCheckpoint(options.homePath, slug))) throw new StoreError("busy");
  }
  /** Finishes uninstalls that stopped half way. It never rejects: what is still pending is retried. */
  const replay = () => replayInterruptedUninstalls(options.homePath).then(result => {
    if (result.retired.length > 0 || result.pending.length > 0) console.warn("[store] interrupted uninstalls", `retired=${result.retired.length}`, `pending=${result.pending.length}`);
  }, (error: unknown) => console.warn("[store] uninstall replay failed", error instanceof Error ? error.name : "UnknownError"));
  // At start-up, for a gateway that stopped between the move and the retirement.
  void replay();
  return {
    list,
    async uninstall(slug: string): Promise<StoreUninstallResult> {
      await replay();
      const { app, trashPath, entryId } = await withOwnerFileMutation(options.homePath, async () => {
        // File API writes use the same lock. Check Store ownership before moving the folder.
        const app = (await list()).find(item => item.slug === slug);
        if (!app) throw new StoreError("not_found");
        await refuseWhilePublicationPending(slug);
        // Keep the app's data and install record so no other listing can reuse this slug.
        // For older Made by Matrix installs, write the missing record before the move.
        const createdRecord = app.firstParty && !await hasInstallRecord(options.homePath, slug);
        if (createdRecord) {
          await writeFirstPartyInstallRecord(options.homePath, slug, { id: app.listingId, version: app.version, worksWith: app.worksWith }, []);
        }
        // The move and the grant's retirement are one uninstall: the journal is on disk before
        // the first and removed after the second, so whatever stops in between is finished later
        // (replayInterruptedUninstalls). Without it nothing is moved.
        await writeUninstallJournal(options.homePath, { slug, startedAt: new Date(now()).toISOString(), createdRecord });
        const moved = await fileDelete(options.homePath, `apps/${slug}`, { withUndo: true });
        if (!moved.ok || !moved.trashPath || !moved.entryId) {
          // Nothing moved. A journal that cannot be removed is cleared by the next replay.
          await removeUninstallJournal(options.homePath, slug).catch((error: unknown) => console.warn("[store] uninstall journal not removed", error instanceof Error ? error.name : "UnknownError"));
          throw new StoreError(moved.status === 404 ? "not_found" : moved.status === 409 ? "conflict" : "unavailable");
        }
        // The app is gone from the computer: its grant entry leaves the policy with it and waits
        // in the install record for the Undo. The uninstall has happened either way; an entry
        // that could not be retired now keeps its journal and is retired by the next replay.
        try {
          if (!await retireCapabilityGrant(options.homePath, slug, { entryId: moved.entryId, createdRecord })) console.warn("[store] grant not retired: no install record");
          await removeUninstallJournal(options.homePath, slug);
        } catch (error) {
          console.warn("[store] grant not retired yet", error instanceof StoreError ? error.code : error instanceof Error ? error.name : "UnknownError");
        }
        return { app, trashPath: moved.trashPath, entryId: moved.entryId };
      });
      await options.onUninstalled?.({ slug, listingId: app.listingId });
      return { slug, undo: { trashPath, entryId, expiresAt: new Date(now() + STORE_UNDO_MS).toISOString() } };
    },
    async restore(slug: string, trashPath: string, entryId: string): Promise<void> {
      // An Undo of an uninstall whose grant is not retired yet: retire it first, so it is revived below.
      await replay();
      // Check the entry's destination first: a token for another app must change nothing. The entry
      // id passed to trashRestore pins the entry this check read.
      const entry = (await trashList(options.homePath)).entries.find(e => e.trashPath === trashPath.replace(/^\/+/, ""));
      if (!entry) throw new StoreError("not_found");
      if (entry.entryId !== entryId) throw new StoreError("conflict");
      if (entry.originalPath.replace(/^\/+/, "").replace(/\/+$/, "") !== `apps/${slug}`) throw new StoreError("conflict");
      // The same lock as installs and the File API: the grant and the app come back together.
      await withOwnerFileMutation(options.homePath, async () => {
        await refuseWhilePublicationPending(slug);
        // The grant this uninstall retired is in the policy before the app is visible again. A
        // Made by Matrix app is never back without its entry, and when the policy has no room for
        // it the Undo is refused (`busy`) with the app still in Trash.
        const grant = await reviveCapabilityGrant(options.homePath, slug, entryId);
        const restored = await trashRestore(options.homePath, trashPath, entryId);
        if (!restored.ok) {
          await grant?.revert().catch((error: unknown) => console.warn("[store] revived grant not retired again", error instanceof Error ? error.name : "UnknownError"));
          throw new StoreError(restored.status === 404 ? "not_found" : restored.status === 409 ? "conflict" : restored.status === 403 ? "forbidden" : "unavailable");
        }
        if (restored.restoredTo !== `apps/${slug}`) throw new StoreError("conflict");
        await grant?.settle().catch((error: unknown) => console.warn("[store] install record not settled after Undo", error instanceof Error ? error.name : "UnknownError"));
      });
      // The app is back whatever happens next; telling the platform is best effort.
      try {
        const app = (await list()).find(item => item.slug === slug);
        if (app) await options.onRestored?.({ slug, listingId: app.listingId });
      } catch (error) {
        console.warn("[store] restored app not reported", error instanceof Error ? error.name : "UnknownError");
      }
    },
  };
}
