// An AppImage update whose first relaunch loses the single-instance lock must
// not strand installed apps. Runs the pinned electron-updater's own install.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { launcherLinkPath, resolveLauncherCommand, retargetLauncherLink } from "@desktop/main/installed-apps/launcher-command";
import { createUpdater } from "@desktop/main/updates";

const holder = vi.hoisted(() => ({ autoUpdater: null as unknown }));
vi.mock("electron", () => ({ app: { isPackaged: true } }));
vi.mock("electron-updater", () => ({ get autoUpdater() { return holder.autoUpdater; } }));

const { AppImageUpdater } = createRequire(resolve(import.meta.dirname, "../../desktop/package.json"))("electron-updater") as typeof import("electron-updater");

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "matrix-appimage-update-"));
  vi.stubEnv("OPERATOR_UPDATE_FEED", "https://updates.example.com");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function installUpdate(stableLinkPath: string, onRelaunch: () => void) {
  const v1 = join(root, "Matrix-OS-0.1.24-linux-x86_64.AppImage");
  const staged = join(root, "pending", "Matrix-OS-0.1.25-linux-x86_64.AppImage");
  await mkdir(join(root, "pending"));
  await writeFile(v1, "elf v1");
  await writeFile(staged, "elf v2");
  vi.stubEnv("APPIMAGE", v1);
  const command = await resolveLauncherCommand({ platform: "linux", isPackaged: true, execPath: "/tmp/.mount/matrix-os", appPath: "x", appImage: v1, stableLinkPath });

  const real = new AppImageUpdater(null, {
    version: "0.1.24", name: "Matrix OS", isPackaged: true, appUpdateConfigPath: "", userDataPath: root, baseCachePath: root,
    whenReady: async () => undefined, relaunch: () => undefined, quit: () => undefined, onQuit: () => undefined,
  } as never);
  const internals = real as unknown as { downloadedUpdateHelper: unknown; spawnLog: unknown; install(silent: boolean, run: boolean): boolean };
  internals.downloadedUpdateHelper = { file: staged, downloadedFileInfo: { isAdminRightsRequired: false } };
  // The relaunched process loses the lock and exits before any launcher setup.
  internals.spawnLog = async () => { onRelaunch(); return true; };
  real.logger = null;
  vi.spyOn(real, "quitAndInstall").mockImplementation(() => { internals.install(false, true); });
  vi.spyOn(real, "checkForUpdates").mockImplementation(async () => {
    real.emit("update-downloaded", { version: "0.1.25" } as never);
    return { updateInfo: { version: "0.1.25" } } as never;
  });
  holder.autoUpdater = real;

  const updater = createUpdater({
    onAvailable: () => undefined,
    onReady: () => undefined,
    onAppImageRenamed: (path) => retargetLauncherLink(stableLinkPath, path),
  });
  await updater.check();
  expect(await updater.install()).toBe(true);
  return command?.exePath;
}

it("repoints launchers before the relaunch, so losing the single-instance lock cannot strand them", async () => {
  let atRelaunch = "";
  const link = launcherLinkPath(join(root, "userData"), "matrixos");
  const launcher = await installUpdate(link, () => { atRelaunch = readFileSync(link, "utf8"); });
  expect(atRelaunch).toBe("elf v2");
  expect(await readFile(launcher!, "utf8")).toBe("elf v2");
});

it("still relaunches when the link cannot be repointed", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await writeFile(join(root, "userData"), "not a folder");
  const relaunch = vi.fn();
  await installUpdate(launcherLinkPath(join(root, "userData"), "matrixos"), relaunch);
  expect(relaunch).toHaveBeenCalledOnce();
  expect(warn).toHaveBeenCalledWith("[installed-apps] launcher link not updated:", expect.any(String));
});
