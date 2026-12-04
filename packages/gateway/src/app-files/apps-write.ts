import { stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { BigIntStats } from "node:fs";
import { GrantsUnavailableError } from "../app-os/grant-store.js";
import { AppFileError, errnoCode } from "./errors.js";

const APPS_DIRECTORY = "apps";

/** Admits or refuses a write or mkdir of one resolved location inside the home. */
export type AppFileTargetGuard = (homePath: string, target: string) => Promise<void>;
/**
 * Whether the owner approved `apps.write` for the app and `installation` names
 * that same installed app. False without an installation.
 */
export type AppsWriteCheck = (app: string, installation: string | undefined) => Promise<boolean>;
export const anyAppFileTarget: AppFileTargetGuard = async () => undefined;

async function statOrNull(path: string): Promise<BigIntStats | null> {
  try { return await stat(path, { bigint: true }); }
  catch (error: unknown) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/**
 * Whether a resolved location is the apps directory or inside it. Existing
 * directories are compared by identity, so a disk that ignores case or a
 * second name for the directory gives the same answer. Parents a write would
 * create do not exist yet, and their nearest existing parent decides.
 */
export async function isAppsSubtree(homePath: string, target: string): Promise<boolean> {
  const home = resolve(homePath);
  const first = relative(home, target).split(sep)[0] ?? "";
  if (first === APPS_DIRECTORY) return true;
  const apps = await statOrNull(join(home, APPS_DIRECTORY));
  // Creating "Apps" on a disk that ignores case would create the apps directory.
  if (!apps) return first.normalize("NFKC").toLowerCase() === APPS_DIRECTORY;
  for (let current = target; current !== home && current.startsWith(`${home}${sep}`); current = dirname(current)) {
    const entry = await statOrNull(current);
    if (entry && entry.dev === apps.dev && entry.ino === apps.ino) return true;
  }
  return false;
}

/**
 * App code can run with another app's approvals, so changing it needs the
 * owner's `apps.write` approval on top of `files`, for the installation that
 * asks. Elsewhere, `current` only refuses an installation that was replaced.
 */
export function createAppsWriteGuard({ allowed, current }: {
  allowed: () => Promise<boolean>;
  current: () => Promise<boolean>;
}): AppFileTargetGuard {
  return async (homePath, target) => {
    if (!await isAppsSubtree(homePath, target)) {
      if (!await current()) throw new AppFileError("forbidden", "app was replaced");
      return;
    }
    let approved: boolean;
    try { approved = await allowed(); }
    catch (error: unknown) {
      if (error instanceof GrantsUnavailableError) throw new AppFileError("unavailable", "app approvals unavailable");
      throw error;
    }
    if (!approved) throw new AppFileError("forbidden", "apps.write not approved for this installation");
  };
}
