// The command a Windows or Linux launcher runs (spec 2711, layer 4). Packaged
// Linux ships as an AppImage: `process.execPath` lies inside its temporary
// mount, which is gone once Matrix quits, and the AppImage file named by
// `APPIMAGE` is versioned, so an update deletes it and starts the new one
// under a new name. Launchers therefore run a stable link that every start
// points at the current AppImage. Without a usable AppImage or link, Linux
// installs are unavailable rather than writing a launcher that cannot start.
import { randomBytes } from "node:crypto";
import { mkdir, rename, rm, stat, symlink } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";

export interface LauncherCommand {
  exePath: string;
  /** The app path for an unpackaged run; empty when packaged. */
  baseArgs: string[];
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
    await pointLink(options.stableLinkPath, appImage);
    return { exePath: options.stableLinkPath, baseArgs: [] };
  } catch (error: unknown) {
    console.warn("[installed-apps] AppImage launcher link unavailable:", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

/** Atomically (re)points `link` at `target`: a fresh link renamed over the old one. */
async function pointLink(link: string, target: string): Promise<void> {
  await mkdir(dirname(link), { recursive: true });
  const temp = `${link}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  try {
    await symlink(target, temp);
    await rename(temp, link);
  } catch (error: unknown) {
    await rm(temp, { force: true }).catch((cleanupError: unknown) => {
      console.warn("[installed-apps] launcher link cleanup failed:", cleanupError instanceof Error ? cleanupError.name : "UnknownError");
    });
    throw error;
  }
}
