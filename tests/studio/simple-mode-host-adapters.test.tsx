// @vitest-environment jsdom
// Outcome: on Web (Studio tabs are Window Manager windows) and Electron (Studio tabs live in `useTabs`), entering
// Simple mode opens Home only when no Simple tab is open in that host, and Back to app on Schedules closes that
// host's tab. Faults detected: a host adapter that reads the wrong store or path (Home stacked on a restored
// Simple tab, or never opened), and Back to app closing nothing or the wrong tab.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  railItems, resolveTabSurface, setStudioMode, sidebarPanes, studioCommands, tabSurfaces, type StudioHost,
} from "@matrix-os/ui/studio";
import { SCHEDULES_PATH, SIMPLE_PATHS } from "@matrix-os/ui/simple-mode";
import { registerSimpleModeWebStudio } from "../../shell/src/components/simple-mode/simple-mode-studio";
import { useWindowManager } from "../../shell/src/hooks/useWindowManager";
import { registerSimpleModeDesktopStudio } from "@desktop/renderer/src/features/simple-mode/simple-mode-studio";
import { useTabs } from "@desktop/renderer/src/stores/tabs";

let undo: (() => void) | null = null;
beforeEach(() => {
  window.localStorage.clear();
  act(() => setStudioMode("simple"));
});
afterEach(() => {
  cleanup();
  undo?.();
  undo = null;
  for (const registry of [sidebarPanes, studioCommands, tabSurfaces, railItems]) registry.clear();
});

function host() {
  const openTab = vi.fn();
  return { host: { openTab, openSettings: vi.fn() } satisfies StudioHost, openTab };
}

function renderSimplePane() {
  const Pane = sidebarPanes.get("simple")!.component;
  render(<Pane />);
}

function renderSchedules(tabId: string) {
  const ref = { kind: "builtin" as const, computerId: "local", path: SCHEDULES_PATH };
  const Surface = resolveTabSurface(ref)!.component;
  render(<Surface tabId={tabId} tabRef={ref} active />);
}

describe("Web Desktop / Web Canvas adapter", () => {
  beforeEach(() => { useWindowManager.setState({ windows: [] }); });

  it("opens Home when no Simple window is open, and not over a restored one", async () => {
    const first = host();
    undo = registerSimpleModeWebStudio(first.host);
    renderSimplePane();
    expect(first.openTab).toHaveBeenCalledWith(expect.objectContaining({ path: SIMPLE_PATHS.home }), { title: "Home" });
    cleanup();
    undo();
    for (const registry of [sidebarPanes, studioCommands, tabSurfaces, railItems]) registry.clear();
    act(() => { useWindowManager.getState().openWindow("Automations", SIMPLE_PATHS.automations, 0); });
    const second = host();
    undo = registerSimpleModeWebStudio(second.host);
    renderSimplePane();
    expect(await screen.findByText("Acme Studio")).toBeInTheDocument();
    expect(second.openTab).not.toHaveBeenCalled();
  });

  it("Back to app closes the Schedules window", async () => {
    act(() => { useWindowManager.getState().openWindow("Schedules", SCHEDULES_PATH, 0); });
    const win = useWindowManager.getState().windows.find((w) => w.path === SCHEDULES_PATH)!;
    undo = registerSimpleModeWebStudio(host().host);
    renderSchedules(win.id);
    fireEvent.click(await screen.findByRole("button", { name: "Back to app" }));
    expect(useWindowManager.getState().windows.some((w) => w.id === win.id)).toBe(false);
  });
});

describe("Electron Desktop adapter", () => {
  beforeEach(() => { useTabs.setState({ tabs: [], activeTabId: null }); });

  it("opens Home when no Simple tab is open, and not over a restored one", async () => {
    const first = host();
    undo = registerSimpleModeDesktopStudio(first.host);
    renderSimplePane();
    expect(first.openTab).toHaveBeenCalledWith(expect.objectContaining({ path: SIMPLE_PATHS.home }), { title: "Home" });
    cleanup();
    undo();
    for (const registry of [sidebarPanes, studioCommands, tabSurfaces, railItems]) registry.clear();
    act(() => { useTabs.getState().openTab({ kind: "studio", title: "Home", studioRef: { kind: "builtin", computerId: "local", path: SIMPLE_PATHS.home } }); });
    const second = host();
    undo = registerSimpleModeDesktopStudio(second.host);
    renderSimplePane();
    expect(await screen.findByText("Acme Studio")).toBeInTheDocument();
    expect(second.openTab).not.toHaveBeenCalled();
  });

  it("Back to app closes the Schedules tab", async () => {
    let tabId = "";
    act(() => { tabId = useTabs.getState().openTab({ kind: "studio", title: "Schedules", studioRef: { kind: "builtin", computerId: "local", path: SCHEDULES_PATH } }); });
    undo = registerSimpleModeDesktopStudio(host().host);
    renderSchedules(tabId);
    fireEvent.click(await screen.findByRole("button", { name: "Back to app" }));
    expect(useTabs.getState().tabs.some((t) => t.id === tabId)).toBe(false);
  });
});
