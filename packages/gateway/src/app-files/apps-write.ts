import { GrantsUnavailableError } from "../app-os/grant-store.js";
import { AppFileError } from "./errors.js";
import { homeEntryContaining } from "./home-entries.js";

const APPS_DIRECTORY = "apps";

/** Admits or refuses a write or mkdir of one resolved location inside the home. */
export type AppFileTargetGuard = (homePath: string, target: string) => Promise<void>;
/** What the App OS API knows about the app that asks. */
export interface AppFileApprovals {
  /**
   * Whether the owner approved `apps.write` for the app and `installation`
   * names that same installed app. False without an installation.
   */
  appsWrite(app: string, installation: string | undefined): Promise<boolean>;
  /** Whether `installation` names the eligible app installed now. */
  current(app: string, installation: string): Promise<boolean>;
}
export const anyAppFileTarget: AppFileTargetGuard = async () => undefined;

/** Whether a resolved location is the apps directory or inside it, under any name. See `homeEntryContaining`. */
export async function isAppsSubtree(homePath: string, target: string): Promise<boolean> {
  return await homeEntryContaining(homePath, target, [APPS_DIRECTORY]) !== null;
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
