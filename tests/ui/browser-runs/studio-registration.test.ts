import { afterEach, describe, expect, it, vi } from "vitest";
import { BROWSER_RUNS_FLAG } from "../../../packages/ui/src/browser-runs/default-client.js";
import { registerBrowserRunsStudio } from "../../../packages/ui/src/browser-runs/studio-registration.js";
import { rightPanelTabs, studioCommands, tabSurfaces, visibleEntries } from "../../../packages/ui/src/studio/registry/registries.js";
import { settingsPages, visibleSettingsPages } from "../../../packages/ui/src/settings/registry.js";

let remove: (() => void) | null = null;
afterEach(() => { remove?.(); remove = null; });

describe("registerBrowserRunsStudio", () => {
  it("registers the right panel tab, tab surface, command and Settings page behind browser_agent_runs", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    remove = registerBrowserRunsStudio(host);
    expect(rightPanelTabs.get("agent-browser")?.flag).toBe(BROWSER_RUNS_FLAG);
    expect(tabSurfaces.get("builtin:__browser-runs__")?.flag).toBe(BROWSER_RUNS_FLAG);
    expect(settingsPages.get("browser")?.flag).toBe(BROWSER_RUNS_FLAG);
    studioCommands.get("browser-runs.open")!.run();
    expect(host.openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "local", path: "__browser-runs__" }, { title: "Browser runs" });
  });

  // Fault: the skeleton shows up for everyone before the flag is turned on.
  it("hides every entry while the flag is off, and registering twice is a no-op", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    remove = registerBrowserRunsStudio(host);
    const again = registerBrowserRunsStudio(host);
    again();
    expect(visibleEntries(rightPanelTabs.list(), () => false).some((tab) => tab.id === "agent-browser")).toBe(false);
    expect(visibleEntries(tabSurfaces.list(), () => false).some((s) => s.id === "builtin:__browser-runs__")).toBe(false);
    expect(visibleSettingsPages(settingsPages.list()).some((page) => page.id === "browser")).toBe(false);
    expect(tabSurfaces.get("builtin:__browser-runs__")).toBeTruthy();
  });
});
