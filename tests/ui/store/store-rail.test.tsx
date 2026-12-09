// @vitest-environment jsdom
// Outcome (D68, requests/ws12-to-ws3-tab-rail-and-scope.md): the Matrix Store tab belongs to the Apps
// rail, so opening it from the palette or the Apps entry shows the Apps pane (79.1 left column) beside
// it; the owner can still pick another rail while the Store stays active.
// Faults detected: the Store opened from ⌘K leaving the Computers pane selected, the rail snapping back
// to Apps on every render, and the Apps pane missing because nothing registers the "apps" sidebar pane.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { sidebarPanes, studioCommands, tabSurfaceMeta, tabSurfaces, useFollowTabRail, useRailPane, type StudioHost } from "@matrix-os/ui/studio";
import { MATRIX_STORE_BUILTIN_PATH, registerStoreAppsPane, registerStoreStudioSurfaces, type AppsPaneSource } from "@matrix-os/ui/store";

const files: StudioTabRef = { kind: "builtin", computerId: "local", path: "__file-browser__" };
const source: AppsPaneSource = {
  useApps: () => ({ status: "ready", items: [] }),
  useStoreOpen: () => true,
  openApp: () => undefined,
};

let opened: StudioTabRef[] = [];
const host = { openTab: vi.fn((ref: StudioTabRef) => { opened.push(ref); }) } as unknown as StudioHost;
const disposers: Array<() => void> = [];

beforeEach(() => {
  opened = [];
  registerStoreStudioSurfaces(host, () => null);
  disposers.push(registerStoreAppsPane(host, source));
});
afterEach(() => {
  cleanup();
  for (const dispose of disposers.splice(0)) dispose();
  tabSurfaces.clear();
  studioCommands.clear();
  sidebarPanes.clear();
});

function Host({ active }: { active: StudioTabRef | null }) {
  const rail = useRailPane(() => true);
  const meta = tabSurfaceMeta(active);
  useFollowTabRail(active ? JSON.stringify(active) : null, meta.railId, rail.select);
  const Pane = sidebarPanes.list().find(p => p.railId === rail.activeId)?.component;
  return (
    <div>
      <span data-testid="rail">{rail.activeId}</span>
      <button type="button" onClick={() => rail.select("studio")}>Studio rail</button>
      {Pane ? <Pane /> : null}
    </div>
  );
}

describe("the Matrix Store tab's home rail", () => {
  it("the Store surface names the Apps rail, and an Apps pane is registered for it", () => {
    const store: StudioTabRef = { kind: "builtin", computerId: "local", path: MATRIX_STORE_BUILTIN_PATH };
    expect(tabSurfaceMeta(store).railId).toBe("apps");
    expect(sidebarPanes.list().some(p => p.railId === "apps")).toBe(true);
  });

  it("opening the Store from the palette selects Apps and shows the Apps pane; a manual rail switch survives rerender", () => {
    studioCommands.list().find(c => c.title === "Open Matrix Store")?.run();
    expect(opened).toHaveLength(1);
    const store = opened[0]!;
    const { rerender } = render(<Host active={files} />);
    expect(screen.getByTestId("rail")).toHaveTextContent("studio");
    rerender(<Host active={store} />);
    expect(screen.getByTestId("rail")).toHaveTextContent("apps");
    expect(screen.getByRole("searchbox", { name: "Search apps" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Studio rail" }));
    rerender(<Host active={store} />);
    expect(screen.getByTestId("rail")).toHaveTextContent("studio");
  });

  it("a Store tab opened on another view (My apps) also selects Apps", () => {
    const myApps: StudioTabRef = { kind: "builtin", computerId: "local", path: MATRIX_STORE_BUILTIN_PATH, params: { view: "my-apps" } };
    const { rerender } = render(<Host active={files} />);
    rerender(<Host active={myApps} />);
    expect(screen.getByTestId("rail")).toHaveTextContent("apps");
  });
});
