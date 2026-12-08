// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

// Spec 2792 LC-27. User outcome: every Settings page and Upgrade / Sign out /
// Export are one ⌘K away on Electron Desktop. Faults caught: a page another
// workstream registers later missing from the palette, a command that opens
// the wrong page.
describe("Settings commands in the Studio palette", () => {
  it("adds a command per page, including pages registered later, and opens the page", async () => {
    vi.resetModules();
    const { studioCommands } = await import("../../packages/ui/src/studio/registry/registries.js");
    const { registerSettingsPage } = await import("../../packages/ui/src/settings/registry.js");
    const { useUi } = await import("../../desktop/src/renderer/src/stores/ui");
    const { useTabs } = await import("../../desktop/src/renderer/src/stores/tabs");
    const openTab = vi.spyOn(useTabs.getState(), "openTab").mockImplementation(() => undefined as never);
    registerSettingsPage({ id: "usage", group: "ai", label: "AI usage", icon: () => null, load: async () => () => null });
    const { ensureDesktopSettingsCommands } = await import("../../desktop/src/renderer/src/features/settings/studio-commands");
    ensureDesktopSettingsCommands();
    registerSettingsPage({ id: "voice", group: "ai", label: "Voice", icon: () => null, load: async () => () => null, flag: "studio_v2_voice" });
    const ids = studioCommands.list().map((command) => command.id);
    expect(ids).toEqual(expect.arrayContaining(["settings.usage", "settings.voice", "lifecycle.upgrade", "lifecycle.sign-out", "lifecycle.export"]));
    expect(studioCommands.get("settings.voice")?.flag).toBe("studio_v2_voice");
    studioCommands.get("lifecycle.upgrade")!.run();
    expect(useUi.getState().requestedSettingsSection).toBe("billing");
    expect(openTab).toHaveBeenCalledWith({ kind: "settings", title: "Settings" });
  });
});
