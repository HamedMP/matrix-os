import { lstat, opendir, realpath } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { AppIdentitySchema } from "@matrix-os/contracts";
import { APP_INDEX_SKIP_DIRS } from "../app-runtime/app-index.js";
import { resolveWithinHome } from "../path-security.js";
import { directoryBinding } from "./trust.js";

const MAX_SCAN_ENTRIES = 20_000;

export interface InstallationRef { app: string; binding: string }
/**
 * `unknown`: the apps could not be read completely, so nothing may be concluded.
 * `gone`: the directory no longer exists or no longer has this identity.
 */
export type InstallationLocation =
  | { state: "installed" | "no_manifest"; appDir: string } | { state: "gone" | "unknown" };

/** Ignores case, as a disk can. */
export function isAppManifestPath(path: string): boolean {
  return basename(path).toLowerCase() === "matrix.json";
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
}

/** The directory of every binding under `apps/`. Incomplete when one is unreadable or there are too many entries. */
async function scan(appsDir: string, maxEntries: number): Promise<{ found: Map<string, string>; complete: boolean }> {
  const found = new Map<string, string>();
  const pending = [""];
  let visited = 0;
  try {
    for (let prefix = pending.pop(); prefix !== undefined; prefix = pending.pop()) {
      for await (const entry of await opendir(join(appsDir, prefix))) {
        if (++visited > maxEntries) return { found, complete: false };
        if (!entry.isDirectory() || APP_INDEX_SKIP_DIRS.has(entry.name)) continue;
        const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
        const binding = await directoryBinding(join(appsDir, relativePath));
        if (binding) found.set(binding, relativePath);
        pending.push(relativePath);
      }
    }
    return { found, complete: true };
  } catch (error: unknown) {
    console.warn("[app-os] app directories unreadable", error instanceof Error ? error.name : "UnknownError");
    return { found, complete: false };
  }
}

/**
 * Finds installations by directory, not by manifest: an app with a broken
 * manifest or a duplicate slug is still installed. One locator scans at most once.
 */
export function createInstallationLocator(homePath: string, maxEntries = MAX_SCAN_ENTRIES) {
  const appsDir = join(homePath, "apps");
  let scanned: ReturnType<typeof scan> | undefined;

  async function withManifest(appDir: string): Promise<InstallationLocation> {
    try { await lstat(join(appDir, "matrix.json")); }
    catch (error: unknown) {
      if (isMissing(error)) return { state: "no_manifest", appDir };
      throw error;
    }
    return { state: "installed", appDir };
  }

  return async ({ app, binding }: InstallationRef): Promise<InstallationLocation> => {
    try {
      const named = join(appsDir, app);
      if (await directoryBinding(named) === binding) return await withManifest(named);
      // An identity that is a slug names no directory.
      const { found, complete } = await (scanned ??= scan(appsDir, maxEntries));
      const relativePath = found.get(binding);
      if (relativePath === undefined) return { state: complete ? "gone" : "unknown" };
      // A directory whose path is an identity is known by that path, so it was moved here.
      return AppIdentitySchema.safeParse(relativePath).success ? { state: "gone" } : await withManifest(join(appsDir, relativePath));
    } catch (error: unknown) {
      console.warn("[app-os] app directory unreadable", error instanceof Error ? error.name : "UnknownError");
      return { state: "unknown" };
    }
  };
}

/** The bindings that stop being installed when `path`, a manifest or a directory, is removed. */
export async function bindingsRemovedWith(homePath: string, path: string, entries: () => Promise<InstallationRef[]>): Promise<string[]> {
  if (!resolveWithinHome(homePath, path)) return [];
  if (isAppManifestPath(path)) {
    const binding = await directoryBinding(await realpath(dirname(path)));
    return binding ? [binding] : [];
  }
  const target = join(await realpath(dirname(path)), basename(path));
  if (!await directoryBinding(target)) return [];
  const locate = createInstallationLocator(await realpath(homePath));
  const bindings: string[] = [];
  for (const entry of await entries()) {
    const location = await locate(entry);
    if ("appDir" in location && (location.appDir === target || location.appDir.startsWith(`${target}${sep}`))) bindings.push(entry.binding);
  }
  return bindings;
}
