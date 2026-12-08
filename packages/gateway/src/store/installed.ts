import { z } from "zod/v4";
import { firstPartyListingFromGalleryApp, StoreError, StoreWorksWithSchema, STORE_UNDO_MS, type StoreInstalledApp, type StoreUninstallResult, type StoreWorksWith } from "@matrix-os/contracts/store";
import { hasInstallRecord, readInstallRecord, writeFirstPartyInstallRecord } from "./community-installer.js";
import { withOwnerFileMutation } from "../owner-file-mutations.js";
import type { AppGalleryService } from "../app-gallery/service.js";
import { fileDelete, trashList, trashRestore } from "../trash.js";
import { FIRST_PARTY_PUBLISHED_AT } from "./catalog-service.js";
import { listCommunityInstalls } from "./community-installs.js";
import { quarantinedListings } from "./kill-list.js";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * The gallery's installed flag only says a manifest with that slug exists. A Store install is the
 * gallery's own manifest in exactly apps/<id>: icon gallery-<id>, first-party, not imported.
 */
export async function isGalleryInstall(homePath: string, id: string, launchPath: string | undefined): Promise<boolean> {
  if (launchPath !== `apps/${id}`) return false;
  try {
    const manifest = JSON.parse(await readFile(join(homePath, "apps", id, "matrix.json"), "utf8")) as Record<string, unknown>;
    return manifest.icon === `gallery-${id}` && manifest.listingTrust === "first_party" && !("installed_from" in manifest) && !("forked_from" in manifest);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || error instanceof SyntaxError) return false;
    throw error;
  }
}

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
    return [...community, ...verified.map(app => {
      const listing = firstPartyListingFromGalleryApp(app, FIRST_PARTY_PUBLISHED_AT);
      return {
        slug: app.id, listingId: listing.id, name: app.installedName ?? app.name, version: listing.version, creator: listing.creator,
        icon: listing.icon, worksWith: listing.worksWith, launchPath: app.launchPath!, firstParty: true,
      };
    })].map(app => (killed.has(app.listingId) ? { ...app, quarantined: true } : app));
  }
  return {
    list,
    async uninstall(slug: string): Promise<StoreUninstallResult> {
      const app = (await list()).find(item => item.slug === slug);
      // Only apps the Store installed: an owner-built app with the same folder name is never touched here.
      if (!app) throw new StoreError("not_found");
      // Only the folder moves. The app's data stays, and so does its install record
      // (data/store-installs/<slug>.json): it says whose data that is, so no other listing can
      // install under this slug and open it (assertSlugNotHeldByAnotherListing).
      // A Made by Matrix app installed before the Store kept records for them gets its record
      // now, before its folder goes, so its slug is held from here on too.
      if (app.firstParty) {
        await withOwnerFileMutation(options.homePath, async () => {
          if (!await hasInstallRecord(options.homePath, slug)) await writeFirstPartyInstallRecord(options.homePath, slug, { id: app.listingId, version: app.version, worksWith: app.worksWith }, []);
        });
      }
      const moved = await fileDelete(options.homePath, `apps/${slug}`, { withUndo: true });
      if (!moved.ok || !moved.trashPath || !moved.entryId) {
        throw new StoreError(moved.status === 404 ? "not_found" : moved.status === 409 ? "conflict" : "unavailable");
      }
      await options.onUninstalled?.({ slug, listingId: app.listingId });
      return { slug, undo: { trashPath: moved.trashPath, entryId: moved.entryId, expiresAt: new Date(now() + STORE_UNDO_MS).toISOString() } };
    },
    async restore(slug: string, trashPath: string, entryId: string): Promise<void> {
      // Check the entry's destination first: a token for another app must change nothing. The entry
      // id passed to trashRestore pins the entry this check read.
      const entry = (await trashList(options.homePath)).entries.find(e => e.trashPath === trashPath.replace(/^\/+/, ""));
      if (!entry) throw new StoreError("not_found");
      if (entry.entryId !== entryId) throw new StoreError("conflict");
      if (entry.originalPath.replace(/^\/+/, "").replace(/\/+$/, "") !== `apps/${slug}`) throw new StoreError("conflict");
      const restored = await trashRestore(options.homePath, trashPath, entryId);
      if (!restored.ok) throw new StoreError(restored.status === 404 ? "not_found" : restored.status === 409 ? "conflict" : restored.status === 403 ? "forbidden" : "unavailable");
      if (restored.restoredTo !== `apps/${slug}`) throw new StoreError("conflict");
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
