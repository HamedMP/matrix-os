import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";

const ProvenanceSchema = z.object({
  name: z.string().max(80).optional(),
  installed_from: z.object({ store: z.object({ listingId: z.string().max(96), versionId: z.string().max(120), version: z.string().max(16).optional() }) }),
}).loose();

export interface CommunityInstall { slug: string; name: string; listingId: string; versionId: string; version: string; path: string }

/** Store-installed community apps, read from their manifests' `installed_from.store` (R-MY-3). */
export async function listCommunityInstalls(homePath: string): Promise<CommunityInstall[]> {
  let names: string[];
  try { names = await readdir(join(homePath, "apps")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const installs: CommunityInstall[] = [];
  for (const slug of names.filter(n => /^[a-z][a-z0-9-]{0,47}$/.test(n)).slice(0, 500)) {
    let raw: unknown;
    try { raw = JSON.parse(await readFile(join(homePath, "apps", slug, "matrix.json"), "utf8")); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR" || error instanceof SyntaxError) continue;
      throw error;
    }
    const parsed = ProvenanceSchema.safeParse(raw);
    if (!parsed.success) continue;
    const from = parsed.data.installed_from.store;
    installs.push({ slug, name: parsed.data.name ?? slug, listingId: from.listingId, versionId: from.versionId, version: from.version ?? "1.0.0", path: `apps/${slug}` });
    if (installs.length >= 200) break;
  }
  return installs;
}
