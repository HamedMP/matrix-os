import { mkdir, mkdtemp, readFile, readlink, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveLauncherCommand } from "../../desktop/src/main/installed-apps/launcher-command";

describe("the command a launcher runs", () => {
  let root: string;
  let appImage: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "matrix-launcher-command-"));
    appImage = join(root, "Matrix-OS.AppImage");
    await writeFile(appImage, "elf");
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const base = { execPath: "/tmp/.mount_MatrixXYZ/matrix-os", appPath: "/tmp/.mount_MatrixXYZ/resources/app.asar" };
  const stableLink = () => join(root, "userData", "installed-app-launcher", "Matrix-OS.AppImage");

  it("runs the AppImage through a stable link on packaged Linux, never its temporary mount", async () => {
    await expect(resolveLauncherCommand({ ...base, platform: "linux", isPackaged: true, appImage, stableLinkPath: stableLink() }))
      .resolves.toEqual({ exePath: stableLink(), baseArgs: [] });
    expect(await readlink(stableLink())).toBe(appImage);
  });

  it("keeps a launcher working across an update between two versioned AppImages", async () => {
    // What AppImageUpdater does for a versioned filename: delete the running file
    // and place the update under its own versioned name, then start it.
    const v1 = join(root, "Matrix-OS-0.1.24-linux-x86_64.AppImage");
    const v2 = join(root, "Matrix-OS-0.1.25-linux-x86_64.AppImage");
    await writeFile(v1, "elf v1");
    const before = await resolveLauncherCommand({ ...base, platform: "linux", isPackaged: true, appImage: v1, stableLinkPath: stableLink() });
    const launcherExec = before!.exePath;

    await unlink(v1);
    await writeFile(v2, "elf v2");
    const after = await resolveLauncherCommand({ ...base, platform: "linux", isPackaged: true, appImage: v2, stableLinkPath: stableLink() });

    expect(after!.exePath).toBe(launcherExec);
    expect(await readFile(launcherExec, "utf8")).toBe("elf v2");
  });

  it("is unavailable when the stable link cannot be written", async () => {
    await mkdir(join(root, "userData"), { recursive: true });
    await writeFile(join(root, "userData", "installed-app-launcher"), "not a folder");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(resolveLauncherCommand({ ...base, platform: "linux", isPackaged: true, appImage, stableLinkPath: stableLink() }))
      .resolves.toBeNull();
    warn.mockRestore();
  });

  it("is unavailable on packaged Linux without a usable APPIMAGE", async () => {
    await mkdir(join(root, "dir.AppImage"));
    await symlink(appImage, join(root, "link.AppImage"));
    for (const candidate of [undefined, "", "Matrix-OS.AppImage", join(root, "missing.AppImage"), join(root, "dir.AppImage")]) {
      await expect(resolveLauncherCommand({ ...base, platform: "linux", isPackaged: true, appImage: candidate, stableLinkPath: stableLink() })).resolves.toBeNull();
    }
    // A symlink to the AppImage still names a regular file.
    await expect(resolveLauncherCommand({ ...base, platform: "linux", isPackaged: true, appImage: join(root, "link.AppImage"), stableLinkPath: stableLink() }))
      .resolves.toEqual({ exePath: stableLink(), baseArgs: [] });
  });

  it("uses the executable plus the app path for unpackaged runs, ignoring APPIMAGE", async () => {
    await expect(resolveLauncherCommand({ execPath: "/opt/electron/electron", appPath: "/src/desktop", platform: "linux", isPackaged: false, appImage, stableLinkPath: stableLink() }))
      .resolves.toEqual({ exePath: "/opt/electron/electron", baseArgs: ["/src/desktop"] });
  });

  it("uses the installed executable on packaged Windows", async () => {
    await expect(resolveLauncherCommand({ execPath: "C:\\Matrix\\Matrix OS.exe", appPath: "x", platform: "win32", isPackaged: true, appImage: undefined, stableLinkPath: stableLink() }))
      .resolves.toEqual({ exePath: "C:\\Matrix\\Matrix OS.exe", baseArgs: [] });
  });
});
