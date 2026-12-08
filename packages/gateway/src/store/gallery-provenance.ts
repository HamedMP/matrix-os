import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SAFE_SLUG } from "../app-runtime/manifest-schema.js";

export function isGalleryManifest(id: string, manifest: unknown): boolean {
  if (typeof manifest !== "object" || manifest === null) return false;
  const fields = manifest as Record<string, unknown>;
  return fields.icon === `gallery-${id}` && fields.listingTrust === "first_party"
    && !Object.hasOwn(fields, "installed_from") && !Object.hasOwn(fields, "forked_from");
}

/**
 * The gallery's installed flag only says a manifest with that slug exists. A Store install is the
 * gallery's own manifest in exactly apps/<id>: icon gallery-<id>, first-party, not imported.
 */
export async function isGalleryInstall(homePath: string, id: string, launchPath: string | undefined): Promise<boolean> {
  if (!SAFE_SLUG.test(id) || launchPath !== `apps/${id}`) return false;
  try {
    const manifest = JSON.parse(await readFile(join(homePath, "apps", id, "matrix.json"), "utf8")) as Record<string, unknown>;
    return isGalleryManifest(id, manifest);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || error instanceof SyntaxError) return false;
    throw error;
  }
}
