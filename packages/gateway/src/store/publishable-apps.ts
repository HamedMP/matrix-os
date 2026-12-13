import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import { isReservedStoreSlug, type StorePublishableApp } from "@matrix-os/contracts/store";

import { isGalleryManifest } from "./gallery-provenance.js";

const ManifestSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  slug: z.string().optional(),
  runtime: z.string().max(16).optional(),
  build: z.object({ output: z.string().optional() }).loose().optional(),
  storage: z.object({ tables: z.record(z.string(), z.unknown()).optional() }).loose().optional(),
}).loose();

const SLUG = /^[a-z][a-z0-9-]{0,47}$/;

/**
 * R-PB-1: owner-built apps only. Apps installed or forked from elsewhere (`installed_from`,
 * `forked_from`) and bundled starters are never offered for publishing. v1 publishes static and
 * vite apps only (R-PB-7).
 */
export async function listPublishableApps(homePath: string, drafts: ReadonlyMap<string, string>): Promise<StorePublishableApp[]> {
  const appsDir = join(homePath, "apps");
  let names: string[];
  try { names = await readdir(appsDir); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const apps: StorePublishableApp[] = [];
  for (const name of names.sort()) {
    if (!SLUG.test(name) || apps.length >= 200) continue;
    let raw: unknown;
    try { raw = JSON.parse(await readFile(join(appsDir, name, "matrix.json"), "utf8")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR" || error instanceof SyntaxError) continue;
      throw error;
    }
    if (typeof raw !== "object" || raw === null || Object.hasOwn(raw, "installed_from") || Object.hasOwn(raw, "forked_from")) continue;
    const manifest = ManifestSchema.safeParse(raw);
    if (!manifest.success || isGalleryManifest(name, raw)) continue;
    const runtime = manifest.data.runtime ?? "static";
    const updated = await stat(join(appsDir, name, "matrix.json")).then(s => s.mtime.toISOString(), () => null);
    apps.push({
      slug: name,
      name: manifest.data.name ?? name,
      runtime,
      // The platform refuses a reserved name too; saying so here spares the owner the whole draft.
      blockedReason: isReservedStoreSlug(name) ? "reserved_name" : runtime === "static" || runtime === "vite" ? null : "needs_server",
      tables: Math.min(64, Object.keys(manifest.data.storage?.tables ?? {}).length),
      updatedAt: updated,
      draftId: drafts.get(name) ?? null,
    });
  }
  return apps;
}
