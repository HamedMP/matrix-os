import { describe, expect, it } from "vitest";
import { DEFAULT_OS_VIEW_DESKTOP_APP_PATHS } from "@matrix-os/contracts";
import { buildWebDesktopIconApps, buildWebDesktopLauncherApps } from "../../shell/src/lib/web-desktop-app-launch.js";
import { resolveBuiltInStartApps } from "../../shell/src/components/taskbar/taskbar-utils.js";
import { isBuiltInAppPath, normalizeBuiltInAppPath } from "../../shell/src/lib/builtin-apps.js";

// Fault detected: Control Tower ships as a built-in window but no web launcher lists it,
// so Web Desktop and Web Canvas users cannot open it.
describe("Control Tower in the web launchers", () => {
  it("is listed in the Web Desktop and Web Canvas launcher with the shipped icon", () => {
    for (const mode of ["desktop", "canvas"] as const) {
      const launcher = buildWebDesktopLauncherApps([], mode);
      const entries = launcher.filter((app) => app.path === "__control-tower__");
      expect(entries).toEqual([expect.objectContaining({ name: "Control Tower", path: "__control-tower__" })]);
      expect(entries[0]!.iconUrl).toMatch(/\/icons\/control-tower\.svg$/);
    }
  });

  it("follows the first-party launcher entries and precedes owner apps", () => {
    const owned = { name: "Budget", path: "apps/budget/index.html" };
    const launcher = buildWebDesktopLauncherApps([owned]);
    const index = launcher.findIndex((app) => app.path === "__control-tower__");
    expect(index).toBe(1 + DEFAULT_OS_VIEW_DESKTOP_APP_PATHS.length);
    expect(launcher.at(-1)).toMatchObject(owned);
  });

  it("does not become a default desktop icon or duplicate a catalog entry", () => {
    expect(buildWebDesktopIconApps([]).some((app) => app.path === "__control-tower__")).toBe(false);
    const launcher = buildWebDesktopLauncherApps([{ name: "Control Tower", path: "__control-tower__", iconUrl: "/icons/custom.png" }]);
    expect(launcher.filter((app) => app.path === "__control-tower__")).toEqual([
      expect.objectContaining({ name: "Control Tower", iconUrl: "/icons/custom.png" }),
    ]);
  });

  it("is pinned in the Windows-design start menus and quick launch", () => {
    expect(resolveBuiltInStartApps([])).toContainEqual(expect.objectContaining({
      name: "Control Tower", path: "__control-tower__", iconUrl: expect.stringMatching(/\/icons\/control-tower\.svg$/),
    }));
  });

  it("routes as a built-in so it never falls through to the file app viewer", () => {
    expect(isBuiltInAppPath("__control-tower__")).toBe(true);
    expect(normalizeBuiltInAppPath("control-tower")).toBe("__control-tower__");
  });
});
