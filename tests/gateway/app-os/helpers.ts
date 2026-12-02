import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { invalidateAppIndexCache } from "../../../packages/gateway/src/app-runtime/app-index";

export interface AppFixture {
  dir?: string;
  name?: string;
  permissions?: string[];
  /** Merged into matrix.json last, for provenance and trust changes. */
  manifest?: Record<string, unknown>;
}

export async function createHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "app-os-"));
  await Promise.all([mkdir(join(home, "system")), mkdir(join(home, "apps"))]);
  return home;
}

export async function removeHome(home: string): Promise<void> {
  await rm(home, { recursive: true, force: true });
  invalidateAppIndexCache();
}

/** Writes a real manifest. `slug` is also the directory unless `dir` names another one. */
export async function installApp(home: string, slug: string, options: AppFixture = {}): Promise<string> {
  const appDir = join(home, "apps", options.dir ?? slug);
  const path = join(appDir, "matrix.json");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({
    name: options.name ?? slug, slug, version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0",
    scope: "personal", listingTrust: "first_party", permissions: options.permissions ?? [], ...options.manifest,
  }));
  invalidateAppIndexCache();
  return appDir;
}

/** The installation the gateway names in `approval_required`, worked out on its own from the documented rule. */
export async function installationOf(home: string, identity: string): Promise<string> {
  const info = await lstat(join(home, "apps", identity), { bigint: true });
  const binding = `${info.ino}:${info.birthtimeNs > BigInt(0) ? info.birthtimeNs : info.ctimeNs}`;
  return createHash("sha256").update(`${identity}\0${binding}`).digest("hex");
}
