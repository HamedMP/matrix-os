// The command a Windows or Linux launcher runs (spec 2711, layer 4). Packaged
// Linux ships as an AppImage: `process.execPath` lies inside its temporary
// mount, which is gone once Matrix quits, and the AppImage file named by
// `APPIMAGE` is versioned, so an update deletes it and starts the new one
// under a new name. Launchers therefore run a stable link that every start,
// and the updater's rename, points at the current AppImage. Without a usable AppImage or link, Linux
// installs are unavailable rather than writing a launcher that cannot start.
import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";

export interface LauncherCommand {
  exePath: string;
  /** The app path for an unpackaged run; empty when packaged. */
  baseArgs: string[];
}

/** One link per deep-link scheme, so channels sharing a data folder never run each other. */
export function launcherLinkPath(userData: string, scheme: string): string {
  return join(userData, "installed-app-launcher", `${scheme}.AppImage`);
}

/** The updater moved the AppImage. The relaunch may lose the single-instance lock before its own setup, so repoint now. */
export function retargetLauncherLink(link: string, appImage: string): void {
  try {
    pointLink(link, appImage);
  } catch (error: unknown) {
    console.warn("[installed-apps] launcher link not updated:", error instanceof Error ? error.name : "UnknownError");
  }
}

export async function resolveLauncherCommand(options: {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  execPath: string;
  appPath: string;
  /** `process.env.APPIMAGE`. */
  appImage: string | undefined;
  /** Absolute path of the link launchers run on packaged Linux (in Matrix's own data folder). */
  stableLinkPath: string;
}): Promise<LauncherCommand | null> {
  if (!options.isPackaged) return { exePath: options.execPath, baseArgs: [options.appPath] };
  if (options.platform !== "linux") return { exePath: options.execPath, baseArgs: [] };
  const appImage = options.appImage;
  if (!appImage || !isAbsolute(appImage)) return null;
  try {
    if (!(await stat(appImage)).isFile()) return null;
  } catch (error: unknown) {
    console.warn("[installed-apps] AppImage unavailable:", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
  if (!isAbsolute(options.stableLinkPath)) return null;
  try {
    pointLink(options.stableLinkPath, appImage);
    return { exePath: options.stableLinkPath, baseArgs: [] };
  } catch (error: unknown) {
    console.warn("[installed-apps] AppImage launcher link unavailable:", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/** Atomically (re)points `link` at `target`. Synchronous: the updater starts the new AppImage as soon as its event returns. */
function pointLink(link: string, target: string): void {
  mkdirSync(dirname(link), { recursive: true });
  const temp = `${link}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  try {
    symlinkSync(target, temp);
    renameSync(temp, link);
  } finally {
    // Already gone after a successful rename.
    rmSync(temp, { force: true });
  }
}
