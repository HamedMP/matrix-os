import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod/v4";
import { StoreError, type StoreSignedArtifact } from "@matrix-os/contracts/store";
import { withOwnerFileMutation } from "../owner-file-mutations.js";
import type { VerifiedFile } from "./artifact-verify.js";

const STAGING_SLOTS = 4;
const PolicySchema = z.object({ apps: z.record(z.string(), z.object({ services: z.record(z.string(), z.array(z.string())) }).loose()) }).loose();

async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

/**
 * R-IN-7: grants name only the listing's declared, unskipped services and actions, under this
 * app's slug. Other apps' entries (owner hand edits) are preserved; the write is tmp + rename.
 */
export async function writeCapabilityGrants(homePath: string, slug: string, capabilities: StoreSignedArtifact["capabilities"], skipped: readonly string[]): Promise<void> {
  const path = join(homePath, "system/app-capabilities.json");
  const skip = new Set(skipped);
  const services = Object.fromEntries(capabilities.filter(c => !skip.has(c.id) && c.actions.length > 0).map(c => [c.id, [...c.actions]]));
  let policy: z.infer<typeof PolicySchema> = { apps: {} };
  try {
    const raw = await readFile(path, "utf8");
    if (raw.length > 65_536) throw new StoreError("unavailable");
    policy = PolicySchema.parse(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error instanceof StoreError ? error : new StoreError("unavailable", error);
  }
  const apps = { ...policy.apps, [slug]: { services } };
  if (Object.keys(apps).length > 100) throw new StoreError("busy");
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify({ ...policy, apps }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  await rename(tmp, path);
}

/** Per-file hashes of what the Store installed, kept outside the app folder (R-MY-5 edit detection). */
export function installRecordPath(homePath: string, slug: string): string {
  return join(homePath, "data/store-installs", `${slug}.json`);
}

export interface InstallRecord { listingId: string; versionId: string; version: string; capabilities: StoreSignedArtifact["capabilities"]; files: Record<string, string> }

async function writeInstallRecord(homePath: string, slug: string, record: InstallRecord): Promise<void> {
  const path = installRecordPath(homePath, slug);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(record), { flag: "wx", mode: 0o600 });
  await rename(tmp, path);
}

export type InstallProgress = (step: "verified" | "staged" | "grants" | "published") => void;

/**
 * Community install (R-IN-9b steps 3-8): stage privately in data/store-staging/install-<id>,
 * stamp installed_from, write grants, then publish by renaming the staged folder into apps/<slug>
 * last. A failure before publish leaves only private staging (removed here, or by the sweeper).
 */
export async function installCommunityApp(options: { homePath: string; signed: StoreSignedArtifact; files: VerifiedFile[]; manifest: Record<string, unknown>; skipped: readonly string[]; jobId: string; onProgress?: InstallProgress; replaceExisting?: (target: string) => Promise<void> }): Promise<{ path: string; slug: string }> {
  const { homePath, signed } = options;
  const slug = signed.slug;
  const stagingRoot = join(homePath, "data/store-staging/installs");
  const stage = join(stagingRoot, options.jobId);
  const target = join(homePath, "apps", slug);
  await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
  try {
    await rm(stage, { recursive: true, force: true });
    for (const file of options.files) {
      if (file.path === "matrix.json") continue;
      const destination = join(stage, file.path);
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      await writeFile(destination, file.bytes, { flag: "wx", mode: 0o600 });
    }
    options.onProgress?.("staged");
    const manifest = {
      ...options.manifest, name: signed.name, slug, runtime: options.manifest.runtime ?? "static",
      installed_from: { store: { listingId: signed.listingId, versionId: signed.versionId, version: signed.version } },
    };
    delete (manifest as Record<string, unknown>).listingTrust;
    await withOwnerFileMutation(homePath, async () => {
      // An update moves the previous version to Trash first (recoverable); a fresh install never overwrites.
      if (await exists(target)) {
        if (!options.replaceExisting) throw new StoreError("conflict");
        await options.replaceExisting(target);
      }
      await writeCapabilityGrants(homePath, slug, signed.capabilities, options.skipped);
      options.onProgress?.("grants");
      // matrix.json is written last inside the staged folder, then the folder is published at once.
      await writeFile(join(stage, "matrix.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      await mkdir(join(homePath, "apps"), { recursive: true });
      await rename(stage, target);
      const hashes: Record<string, string> = {};
      for (const file of options.files) if (file.path !== "matrix.json") hashes[file.path] = createHash("sha256").update(file.bytes).digest("hex");
      await writeInstallRecord(homePath, slug, { listingId: signed.listingId, versionId: signed.versionId, version: signed.version, capabilities: signed.capabilities, files: hashes });
    });
    options.onProgress?.("published");
    return { path: `apps/${slug}`, slug };
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

export { STAGING_SLOTS };
