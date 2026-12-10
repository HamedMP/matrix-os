import { lstat, opendir, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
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

const MANIFEST = "matrix.json";

/** Whether the path could be an app's manifest. Ignores case, as a disk can; `isInstalledManifest` decides. */
export function isAppManifestPath(path: string): boolean {
  return basename(path).toLowerCase() === MANIFEST;
}

/**
 * Whether the path is the manifest an app is installed by. Another spelling
 * is, only while it names the same file, as on a disk that ignores case. An
 * unrelated `MATRIX.JSON` on any other disk is not.
 */
export async function isInstalledManifest(path: string): Promise<boolean> {
  if (basename(path) === MANIFEST) return true;
  if (!isAppManifestPath(path)) return false;
  try {
    const [named, installed] = await Promise.all([lstat(path, { bigint: true }), lstat(join(dirname(path), MANIFEST), { bigint: true })]);
    return named.dev === installed.dev && named.ino === installed.ino;
  } catch (error: unknown) {
    if (!isMissing(error)) console.warn("[app-os] manifest unreadable", error instanceof Error ? error.name : "UnknownError");
    return false;
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
}

export async function isInstalled(appDir: string): Promise<boolean> {
  try { await lstat(join(appDir, MANIFEST)); return true; }
  catch (error: unknown) {
    if (isMissing(error)) return false;
    throw error;
  }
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
    return { state: await isInstalled(appDir) ? "installed" : "no_manifest", appDir };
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

/** Whether the app index looks for a manifest in this directory. Both paths are real ones. */
function holdsApps(appsDir: string, directory: string): boolean {
  const path = relative(appsDir, directory);
  return path !== "" && path.split(sep).every(segment => segment !== ".." && !APP_INDEX_SKIP_DIRS.has(segment));
}

/** The bindings that stop being installed when `path`, a manifest or a directory, is removed. */
export async function bindingsRemovedWith(homePath: string, path: string, entries: () => Promise<InstallationRef[]>): Promise<string[]> {
  if (!resolveWithinHome(homePath, path)) return [];
  const appsDir = await realpath(join(homePath, "apps"));
  if (await isInstalledManifest(path)) {
    const directory = await realpath(dirname(path));
    const binding = holdsApps(appsDir, directory) ? await directoryBinding(directory) : null;
    return binding ? [binding] : [];
  }
  const target = join(await realpath(dirname(path)), basename(path));
  if (!await directoryBinding(target)) return [];
  const home = await realpath(homePath);
  const locate = createInstallationLocator(home);
  const bindings = new Set<string>();
  for (const entry of await entries()) {
    const location = await locate(entry);
    if ("appDir" in location && (location.appDir === target || location.appDir.startsWith(`${target}${sep}`))) bindings.add(entry.binding);
  }
  // Apps nobody asked for since the start: an ID from before it may still be in use.
  if (target === appsDir || holdsApps(appsDir, target)) {
    const own = target === appsDir ? null : await directoryBinding(target);
    for (const [binding, directory] of [...(own ? [[own, ""] as const] : []), ...(await scan(target, MAX_SCAN_ENTRIES)).found]) {
      try { if (await isInstalled(join(target, directory))) bindings.add(binding); }
      catch (error: unknown) {
        console.warn("[app-os] app directory unreadable", error instanceof Error ? error.name : "UnknownError");
        bindings.add(binding);
      }
    }
  }
  return [...bindings];
}

/** The binding of the directory in which `path` may create the manifest. None while there is one. */
export async function bindingCreatedWith(homePath: string, path: string): Promise<string[]> {
  if (!resolveWithinHome(homePath, path) || !isAppManifestPath(path)) return [];
  const directory = await realpath(dirname(path));
  if (!holdsApps(await realpath(join(homePath, "apps")), directory)) return [];
  const binding = await isInstalled(directory) ? null : await directoryBinding(directory);
  return binding ? [binding] : [];
}
