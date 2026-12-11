// @vitest-environment jsdom
// Outcome (requests/ws12-to-ws3-tab-rail-and-scope.md): a tab whose surface names a home rail selects
// that rail when it becomes active, however it was opened (palette, link, restore), so its navigation
// shows in Studio's sidebar; the owner can still pick another rail while it stays active. An
// organization-scoped tab shows its scope chip.
// Faults detected: Discover opened from Ctrl+K leaving the Computers pane (second nav column in the
// tab), the rail snapping back to Team on every render, a scope chip missing or shown in personal context.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Sparkles } from "lucide-react";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import {
  registerSidebarPane, registerTabSurface, sidebarPanes, Tab, tabSurfaces, tabSurfaceMeta, useFollowTabRail, useRailPane,
} from "@matrix-os/ui/studio";

const discover = (instance?: string): StudioTabRef => ({ kind: "builtin", computerId: "local", path: "__discover__", ...(instance ? { instance } : {}) });
const files: StudioTabRef = { kind: "builtin", computerId: "local", path: "__file-browser__" };

beforeEach(() => {
  registerSidebarPane({ id: "team", railId: "team", title: "Team", component: () => <div>Team sidebar</div> });
  registerTabSurface({
    id: "builtin:__discover__", kind: "builtin", path: "__discover__", title: "Discover", icon: Sparkles, railId: "team",
    scopeLabel: (ref) => (ref.kind === "builtin" && ref.instance ? "Company" : null), component: () => null,
  });
});
afterEach(() => {
  cleanup();
  tabSurfaces.clear();
  sidebarPanes.clear();
});

function Host({ activeId, refs }: { activeId: string; refs: Record<string, StudioTabRef> }) {
  const rail = useRailPane(() => true);
  const meta = tabSurfaceMeta(refs[activeId] ?? null);
  useFollowTabRail(activeId, meta.railId, rail.select);
  return (
    <div>
      <span data-testid="rail">{rail.activeId}</span>
      <button type="button" onClick={() => rail.select("studio")}>Studio rail</button>
    </div>
  );
}

describe("a tab surface's home rail", () => {
  it("activating Discover selects Team; the owner can leave it; returning to the tab selects Team again", () => {
    const refs = { a: files, b: discover("org_1") };
    const { rerender } = render(<Host activeId="a" refs={refs} />);
    expect(screen.getByTestId("rail")).toHaveTextContent("studio");
    rerender(<Host activeId="b" refs={refs} />);
    expect(screen.getByTestId("rail")).toHaveTextContent("team");
    fireEvent.click(screen.getByRole("button", { name: "Studio rail" }));
    rerender(<Host activeId="b" refs={refs} />);
    expect(screen.getByTestId("rail")).toHaveTextContent("studio");
    rerender(<Host activeId="a" refs={refs} />);
    rerender(<Host activeId="b" refs={refs} />);
    expect(screen.getByTestId("rail")).toHaveTextContent("team");
  });

  it("a tab without a home rail keeps the current rail", () => {
    const refs = { a: discover(), b: files };
    const { rerender } = render(<Host activeId="a" refs={refs} />);
    rerender(<Host activeId="b" refs={refs} />);
    expect(screen.getByTestId("rail")).toHaveTextContent("team");
  });

  // Fault (WS-12 via t1jb on 3e.5, Figma 3e.5): opening Tasks, whose rail item is not pinned, left the previous rail
  // item lit. The hook names the unpinned home rail so the host lights it (the Rail shows More) until the owner picks
  // another rail item; the sidebar does not move.
  it("names an unpinned home rail without moving the sidebar, until the owner picks a rail item", () => {
    registerTabSurface({ id: "builtin:__tasks__", kind: "builtin", path: "__tasks__", title: "Tasks", icon: Sparkles, railId: "tasks", component: () => null });
    const tasks: StudioTabRef = { kind: "builtin", computerId: "local", path: "__tasks__" };
    function Unpinned({ activeId }: { activeId: string }) {
      const rail = useRailPane(() => true);
      const meta = tabSurfaceMeta(({ a: discover(), b: tasks } as Record<string, StudioTabRef>)[activeId] ?? null);
      const unpinned = useFollowTabRail(activeId, meta.railId, rail.select, (id) => id !== "tasks", rail.activeId);
      return (
        <div>
          <span data-testid="lit">{unpinned ?? rail.activeId}</span>
          <span data-testid="pane">{rail.activeId}</span>
          <button type="button" onClick={() => rail.select("studio")}>Studio rail</button>
        </div>
      );
    }
    const { rerender } = render(<Unpinned activeId="a" />);
    expect(screen.getByTestId("lit")).toHaveTextContent("team");
    rerender(<Unpinned activeId="b" />);
    expect(screen.getByTestId("lit")).toHaveTextContent("tasks");
    expect(screen.getByTestId("pane")).toHaveTextContent("team");
    fireEvent.click(screen.getByRole("button", { name: "Studio rail" }));
    expect(screen.getByTestId("lit")).toHaveTextContent("studio");
    rerender(<Unpinned activeId="a" />);
    expect(screen.getByTestId("lit")).toHaveTextContent("team");
  });
});

describe("tab scope", () => {
  it("keeps Company in the organization tab description", () => {
    expect(tabSurfaceMeta(discover("org_1")).scope).toBe("Company");
    expect(tabSurfaceMeta(discover()).scope).toBeNull();
    const computer = { name: "Main computer", kind: "matrix" as const, connection: "connected" as const };
    render(<Tab id="t1" title="Discover" kind="builtin" computer={computer} scope="Company" active onActivate={() => undefined} onClose={() => undefined} />);
    const tab = screen.getByRole("tab", { name: "Discover" });
    expect(tab).toHaveAttribute("aria-description", "Company");
    expect(tab).not.toHaveTextContent("Company");
  });
});
