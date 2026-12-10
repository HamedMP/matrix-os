import { afterEach, describe, expect, it, vi } from "vitest";
import { railItems, sidebarPanes, studioCommands } from "../../../packages/ui/src/studio/registry/registries.js";
import { registerBrainStudio } from "../../../packages/ui/src/brain/studio-registration.js";

describe("Brain Studio registration", () => {
  afterEach(() => { railItems.clear(); sidebarPanes.clear(); studioCommands.clear(); });

  it("takes the brain rail slot after rabbits, opens the __brain__ tab through the host, and removes everything", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    const remove = registerBrainStudio(host, { computerId: () => "computer:abc" });
    railItems.register({ id: "rabbits", label: "Rabbits", icon: (() => null) as never });
    railItems.register({ id: "apps", label: "Apps", icon: (() => null) as never });
    expect(railItems.list().map((item) => item.id)).toEqual(["rabbits", "brain", "apps"]);
    expect(railItems.get("brain")?.flag).toBe("studio_v2_brain");
    expect(sidebarPanes.get("brain")).toMatchObject({ railId: "brain", flag: "studio_v2_brain" });
    railItems.get("brain")?.onSelect?.();
    expect(host.openTab).toHaveBeenLastCalledWith({ kind: "builtin", computerId: "computer:abc", path: "__brain__" }, { title: "Brain", focus: true });
    studioCommands.get("brain.capture")?.run();
    expect(host.openTab).toHaveBeenLastCalledWith({ kind: "builtin", computerId: "computer:abc", path: "__brain__", params: { view: "capture" } }, { title: "Brain", focus: true });
    expect(studioCommands.get("brain.capture")).toMatchObject({ shortcut: "Mod+Shift+C", flag: "studio_v2_brain" });
    remove();
    expect(railItems.get("brain")).toBeUndefined();
    expect(sidebarPanes.get("brain")).toBeUndefined();
    expect(studioCommands.list()).toEqual([]);
  });

  it("defaults to the local computer", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    registerBrainStudio(host);
    studioCommands.get("brain.open")?.run();
    expect(host.openTab.mock.calls[0]![0]).toMatchObject({ computerId: "local" });
  });
});

describe("Settings → Brain (WS-15 registry)", () => {
  it("lists one Brain page in the AI group behind the Brain flag, loading the host's panel", async () => {
    const { settingsPages, visibleSettingsPages } = await import("../../../packages/ui/src/settings/registry.js");
    const { registerBrainSettingsPage, BRAIN_STUDIO_FLAG } = await import("../../../packages/ui/src/brain/studio-registration.js");
    settingsPages.clear();
    const Panel = () => null;
    const remove = registerBrainSettingsPage(async () => Panel);
    const page = settingsPages.get("brain");
    expect(page).toMatchObject({ id: "brain", group: "ai", label: "Brain", flag: BRAIN_STUDIO_FLAG });
    expect(await page!.load()).toBe(Panel);
    expect(visibleSettingsPages(settingsPages.list(), (flag) => flag !== BRAIN_STUDIO_FLAG)).toEqual([]);
    expect(() => registerBrainSettingsPage(async () => Panel)).not.toThrow();
    remove();
    expect(settingsPages.get("brain")).toBeUndefined();
  });
});
