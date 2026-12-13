import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { AppOrigin } from "@matrix-os/contracts/store";
import { SAFE_SLUG, type AppManifest } from "../app-runtime/manifest-schema.js";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";
import { isGalleryInstall } from "./gallery-provenance.js";

/** As community-installer's install record limit: anything larger is not a record the Store wrote. */
const MAX_INSTALL_RECORD_BYTES = 2 * 1024 * 1024;

/**
 * Whether the Store's install record for `slug` (data/store-installs/<slug>.json) is about an app
 * that is installed now. A record is kept after an uninstall, marked `retired`, as the evidence of
 * whose data the slug holds: it says nothing about an app the owner made under that name later.
 * A record that is there and cannot be read still marks its app as the Store's (as the owner-file
 * routes read it, served-content.ts).
 */
async function hasLiveInstallRecord(homePath: string, slug: string): Promise<boolean> {
  const path = join(homePath, "data/store-installs", `${slug}.json`);
  try { await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return false;
    throw error;
  }
  const record = (await readBoundedJsonFileWithIdentity(path, MAX_INSTALL_RECORD_BYTES))?.value;
  if (typeof record !== "object" || record === null || Array.isArray(record)) return true;
  return !Object.hasOwn(record, "retired");
}

/**
 * Where an app with a manifest came from (contracts `AppOrigin`). A Store install is known by
 * what the Store wrote, never by the manifest's author text:
 * - the stamp the community installer puts in the manifest (`installed_from.store`), which
 *   travels with the folder,
 * - the gallery's own manifest in exactly apps/<slug> (a Made by Matrix starter),
 * - a live install record for apps/<slug>, when the manifest was edited since.
 * An app Matrix ships says so as its author ("system"); the rest is the owner's.
 */
export async function appOrigin(homePath: string, app: { slug: string; relativePath: string; manifest: AppManifest }): Promise<AppOrigin> {
  const stamp = app.manifest.installed_from;
  if (typeof stamp === "object" && stamp !== null && typeof (stamp as { store?: unknown }).store === "object" && (stamp as { store?: unknown }).store !== null) return "store";
  // A record and the gallery's manifest are about the app in apps/<slug>, not a copy elsewhere.
  if (app.relativePath === app.slug && SAFE_SLUG.test(app.slug)) {
    const looksGallery = app.manifest.icon === `gallery-${app.slug}` && app.manifest.listingTrust === "first_party";
    if (looksGallery && await isGalleryInstall(homePath, app.slug, `apps/${app.slug}`)) return "store";
    if (await hasLiveInstallRecord(homePath, app.slug)) return "store";
  }
  return app.manifest.author === "system" ? "system" : "owner";
}
