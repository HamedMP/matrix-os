import { opendir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import { StoreSlugSchema } from "@matrix-os/contracts/store";
import { MAX_APP_MANIFEST_BYTES } from "../app-runtime/app-index.js";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";
import { resolveWithinHome } from "../path-security.js";

const ProvenanceSchema = z.object({
  name: z.string().max(80).optional(),
  installed_from: z.object({ store: z.object({ listingId: z.string().max(96), versionId: z.string().max(120), version: z.string().max(16).optional() }) }),
}).loose();

export interface CommunityInstall { slug: string; name: string; listingId: string; versionId: string; version: string; path: string }

async function readCommunityInstall(appsPath: string, slug: string): Promise<CommunityInstall | null> {
  const path = resolveWithinHome(appsPath, `${slug}/matrix.json`);
  if (!path) return null;
  let document;
  try { document = await readBoundedJsonFileWithIdentity(path, MAX_APP_MANIFEST_BYTES); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return null;
    throw error;
  }
  const parsed = ProvenanceSchema.safeParse(document?.value);
  if (!parsed.success) return null;
  const from = parsed.data.installed_from.store;
  return { slug, name: parsed.data.name ?? slug, listingId: from.listingId, versionId: from.versionId, version: from.version ?? "1.0.0", path: `apps/${slug}` };
}

/** Store-installed community apps, read from their manifests' `installed_from.store` (R-MY-3). */
export async function listCommunityInstalls(homePath: string): Promise<CommunityInstall[]> {
  const appsPath = join(homePath, "apps");
  let names: string[];
  try { names = await readdir(appsPath); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const installs: CommunityInstall[] = [];
  for (const slug of names.filter(n => StoreSlugSchema.safeParse(n).success).slice(0, 500)) {
    const install = await readCommunityInstall(appsPath, slug);
    if (install) installs.push(install);
    if (installs.length >= 200) break;
  }
  return installs;
}

/** Update checks scan all installed manifests in bounded batches under their shared deadline. */
export async function* scanCommunityInstallBatches(homePath: string, signal: AbortSignal): AsyncGenerator<CommunityInstall[]> {
  const appsPath = join(homePath, "apps");
  let directory;
  try { directory = await opendir(appsPath); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  let batch: CommunityInstall[] = [];
  for await (const entry of directory) {
    signal.throwIfAborted();
    if (!entry.isDirectory() || !StoreSlugSchema.safeParse(entry.name).success) continue;
    const install = await readCommunityInstall(appsPath, entry.name);
    if (!install) continue;
    batch.push(install);
    if (batch.length === 50) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length) yield batch;
}
