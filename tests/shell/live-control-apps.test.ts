import { describe, expect, it, vi } from "vitest";
import { liveControlApps, openLiveControlApp } from "../../shell/src/components/live-control/live-control-apps";

// Outcome: asking Live Control for an app by name opens that app, Settings
// opens as the panel it is, and an app that would need a new browser window is
// never promised.
const APPS = [
  { name: "Chat", path: "__chat__" }, { name: "Files", path: "__file-browser__" }, { name: "VS Code", path: "__vscode__" },
  { name: "Settings", path: "__settings__" }, { name: "Connect Apps", path: "__plugins__" }, { name: "Notes", path: "apps/notes/index.html" },
];
const opener = () => ({ openApp: vi.fn(), openSettings: vi.fn() });

describe("apps Live Control can open by name", () => {
  it("leaves out an app that opens in a new browser window", () => {
    expect(liveControlApps(APPS).map((app) => app.name)).toEqual(["Chat", "Files", "Settings", "Connect Apps", "Notes"]);
  });

  it("opens the app a loose spoken name means", () => {
    const open = opener();
    expect(openLiveControlApp(APPS, "the chats app", open)).toBe(true);
    expect(open.openApp).toHaveBeenCalledWith("__chat__", "Chat");
  });

  it("opens Settings as a panel, on the right section", () => {
    const open = opener();
    expect(openLiveControlApp(APPS, "settings", open)).toBe(true);
    expect(openLiveControlApp(APPS, "Connect Apps", open)).toBe(true);
    expect(open.openSettings.mock.calls).toEqual([[], ["integrations"]]);
    expect(open.openApp).not.toHaveBeenCalled();
  });

  it("says no for a name that matches nothing, or only an app it will not open", () => {
    const open = opener();
    expect(openLiveControlApp(APPS, "VS Code", open)).toBe(false);
    expect(openLiveControlApp(APPS, "zzzz", open)).toBe(false);
    expect(open.openApp).not.toHaveBeenCalled();
  });
});
