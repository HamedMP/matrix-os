import { describe, expect, it } from "vitest";
import { DEFAULT_OS_VIEW_DESKTOP_APP_PATHS } from "@matrix-os/contracts";
import { FIXED_DESKTOP_APPS } from "@desktop/renderer/src/features/desktop-shell/desktop-apps";

describe("native desktop default apps", () => {
  it("ships Chat first with the eleven canonical desktop destinations in product order", () => {
    expect(FIXED_DESKTOP_APPS.map((app) => app.id)).toEqual([
      "work",
      "terminal",
      "files",
      "editor",
      "vscode",
      "settings",
      "plugins",
      "browser",
      "cloud-desktop",
      "notes",
      "whiteboard",
      "control-tower",
    ]);
    // Control Tower is launcher-only: the default desktop icons stay the eleven canonical destinations.
    expect(FIXED_DESKTOP_APPS.slice(0, DEFAULT_OS_VIEW_DESKTOP_APP_PATHS.length).map((app) => app.path)).toEqual(DEFAULT_OS_VIEW_DESKTOP_APP_PATHS);
    expect(FIXED_DESKTOP_APPS.at(-1)).toMatchObject({ id: "control-tower", path: "__control-tower__", kind: "control-tower", name: "Control Tower" });
  });

  it("keeps every desktop destination identity unique even when surfaces are shared", () => {
    expect(new Set(FIXED_DESKTOP_APPS.map((app) => app.id)).size).toBe(FIXED_DESKTOP_APPS.length);
  });

  it("deep-links first-party app and Settings destinations", () => {
    expect(FIXED_DESKTOP_APPS.find((app) => app.id === "editor")).toMatchObject({
      kind: "editor",
      name: "Editor",
    });
    expect(FIXED_DESKTOP_APPS.find((app) => app.id === "vscode")).toMatchObject({
      kind: "vscode",
      name: "VS Code",
      color: "#FFFEFC",
    });
    expect(FIXED_DESKTOP_APPS.find((app) => app.id === "plugins")).toMatchObject({
      kind: "settings",
      settingsSection: "services",
    });
    expect(FIXED_DESKTOP_APPS.find((app) => app.id === "notes")).toMatchObject({
      kind: "notes",
    });
    expect(FIXED_DESKTOP_APPS.find((app) => app.id === "whiteboard")).toMatchObject({
      kind: "app",
      slug: "whiteboard",
    });
  });
});
