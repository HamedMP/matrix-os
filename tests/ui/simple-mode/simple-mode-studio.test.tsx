// @vitest-environment jsdom
// Outcome (requests/ws12-to-ws3-simple-mode-slot.md, Figma 52 and 3e): with WS-3's slot, an owner switches Studio to
// Simple mode and sees the Simple sidebar with Home opened for them; the nav opens the Simple pages as Studio tabs
// that belong to the Studio rail; "Switch to Studio" returns and the mode survives a reload. Schedules has its rail
// item after Brain and Tasks waits under "Not pinned"; both open full pages on their own rails.
// Faults detected: Home not opened on entry (or opened over a Simple tab the person already has), nav items that
// open the wrong surface, Simple tabs that select another rail, invalid built-in paths, a Schedules or Tasks entry
// that shows without its flag, Tasks pinned by default, and Back to app that leaves the page open.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import {
  RailPaneHost, railItems, readStoredStudioMode, resolveTabSurface, setStudioMode, sidebarPanes, studioCommands, tabSurfaceMeta, tabSurfaces, useRailPane,
  type StudioHost,
} from "@matrix-os/ui/studio";
import { registerSimpleModeStudio, SCHEDULES_PATH, SIMPLE_PATHS, TASKS_PATH } from "../../../packages/ui/src/simple-mode/studio-registration.js";

const COMPUTER = "computer:primary";

function fakeHost() {
  const opened: { ref: StudioTabRef; title?: string }[] = [];
  const host: StudioHost = { openTab: (ref, options) => { opened.push({ ref, title: options?.title }); }, openSettings: vi.fn() };
  return { host, opened };
}

function Shell() {
  const rail = useRailPane(() => true);
  return rail.pane ? <RailPaneHost pane={rail.pane} /> : <div>Computers sidebar</div>;
}

let undo: (() => void) | null = null;
beforeEach(() => {
  window.localStorage.clear();
  act(() => setStudioMode("studio"));
});
afterEach(() => {
  cleanup();
  undo?.();
  undo = null;
  for (const registry of [sidebarPanes, studioCommands, tabSurfaces, railItems]) registry.clear();
});

function register(options: Partial<Parameters<typeof registerSimpleModeStudio>[1]> = {}) {
  const { host, opened } = fakeHost();
  const closeTab = vi.fn();
  undo = registerSimpleModeStudio(host, { hasSimpleTab: () => false, closeTab, computerId: () => COMPUTER, ...options });
  return { host, opened, closeTab };
}

describe("Simple mode in Studio (joint with WS-3's slot)", () => {
  it("switches to Simple mode, shows the Simple sidebar, opens Home, and switches back", async () => {
    const { opened } = register();
    render(<Shell />);
    expect(screen.getByText("Computers sidebar")).toBeInTheDocument();
    const command = studioCommands.list().find((c) => c.title === "Switch to Simple mode");
    expect(command?.flag).toBe("studio_v2_simple_mode");
    act(() => command!.run());
    expect(await screen.findByText("Acme Studio")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Simple mode" })).toBeInTheDocument();
    expect(opened).toEqual([{ ref: { kind: "builtin", computerId: COMPUTER, path: SIMPLE_PATHS.home }, title: "Home" }]);
    expect(readStoredStudioMode()).toBe("simple");
    fireEvent.click(screen.getByRole("button", { name: "Switch to Studio" }));
    expect(screen.getByText("Computers sidebar")).toBeInTheDocument();
    expect(readStoredStudioMode()).toBe("studio");
  });

  it("doesn't open Home over a Simple tab the person already has (reload in Simple mode)", async () => {
    act(() => setStudioMode("simple"));
    const { opened } = register({ hasSimpleTab: () => true });
    render(<Shell />);
    expect(await screen.findByText("Acme Studio")).toBeInTheDocument();
    expect(opened).toEqual([]);
  });

  it("opens each nav item as its Studio tab and marks it current", async () => {
    act(() => setStudioMode("simple"));
    const { opened } = register({ hasSimpleTab: () => true });
    render(<Shell />);
    const nav = await screen.findByRole("navigation", { name: "Simple mode" });
    fireEvent.click(screen.getByRole("button", { name: /Automations/ }));
    fireEvent.click(screen.getByRole("button", { name: /Results/ }));
    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    expect(opened.map((o) => o.ref.kind === "builtin" ? o.ref.path : o.ref.kind)).toEqual([SIMPLE_PATHS.automations, SIMPLE_PATHS.result, TASKS_PATH]);
    expect(opened[1]!.ref).toMatchObject({ params: { resultId: "weekly-sales" } });
    expect(nav.querySelector('[aria-current="page"]')).toHaveTextContent("Tasks");
  });

  it("registers the Simple pages as valid built-ins on the Studio rail", () => {
    register();
    for (const path of Object.values(SIMPLE_PATHS)) {
      const ref: StudioTabRef = { kind: "builtin", computerId: COMPUTER, path };
      expect(resolveTabSurface(ref)?.flag).toBe("studio_v2_simple_mode");
      expect(tabSurfaceMeta(ref).railId).toBe("studio");
    }
  });
});

describe("Schedules and Tasks rail entries (3e)", () => {
  it("adds Schedules after Brain and Tasks unpinned, each behind its own flag and on its own rail", () => {
    const { opened } = register();
    const schedules = railItems.get("schedules")!;
    const tasks = railItems.get("tasks")!;
    expect(schedules.flag).toBe("studio_v2_schedules");
    expect(schedules.defaultHidden).toBeFalsy();
    expect(tasks).toMatchObject({ flag: "studio_v2_tasks", defaultHidden: true });
    schedules.onSelect!();
    tasks.onSelect!();
    expect(opened.map((o) => o.ref.kind === "builtin" ? o.ref.path : "")).toEqual([SCHEDULES_PATH, TASKS_PATH]);
    expect(tabSurfaceMeta(opened[0]!.ref).railId).toBe("schedules");
    expect(tabSurfaceMeta(opened[1]!.ref).railId).toBe("tasks");
  });

  it("Back to app closes the page's tab", async () => {
    const { closeTab } = register();
    const Surface = resolveTabSurface({ kind: "builtin", computerId: COMPUTER, path: SCHEDULES_PATH })!.component;
    render(<Surface tabId="tab-7" tabRef={{ kind: "builtin", computerId: COMPUTER, path: SCHEDULES_PATH }} active />);
    fireEvent.click(await screen.findByRole("button", { name: "Back to app" }));
    expect(closeTab).toHaveBeenCalledWith("tab-7");
  });
});
