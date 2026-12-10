// @vitest-environment jsdom
// Herdr parity: a split, a close elsewhere or a zoom never remounts a pane that stays on screen.
// Fault detected: PaneGrid nesting each pane under its split node, so Ctrl+Shift+E on a pane unmounted its
// TerminalPane; the remount dropped the canonical socket, reattached as an unfocused observer (scaled-down font)
// and replayed into a fresh xterm (scrollback lost).
import React, { useEffect } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaneNode } from "../../shell/src/stores/terminal-store.js";
import { StudioPaneChromeContext } from "../../shell/src/components/terminal/studio-pane-chrome.js";

const lifecycle = vi.hoisted(() => ({ mounts: new Map<string, number>(), unmounts: new Map<string, number>() }));

vi.mock("../../shell/src/components/terminal/TerminalPane.js", () => ({
  TerminalPane: ({ paneId }: { paneId: string }) => {
    useEffect(() => {
      lifecycle.mounts.set(paneId, (lifecycle.mounts.get(paneId) ?? 0) + 1);
      return () => { lifecycle.unmounts.set(paneId, (lifecycle.unmounts.get(paneId) ?? 0) + 1); };
    }, [paneId]);
    return <span data-testid={`pane-${paneId}`} />;
  },
}));

import { PaneGrid } from "../../shell/src/components/terminal/PaneGrid.js";

const theme = { mode: "dark", colors: {} } as never;
const chrome = { computer: { name: "Main computer", kind: "matrix" as const, connection: "connected" as const }, titleOf: () => null };
const leaf = (id: string): PaneNode => ({ type: "pane", id, cwd: "projects", sessionId: `tws_a:tt_${id}` });
const split = (direction: "horizontal" | "vertical", a: PaneNode, b: PaneNode, ratio = 0.5): PaneNode => ({ type: "split", direction, ratio, children: [a, b] });

const one = leaf("a");
const right = split("horizontal", leaf("a"), leaf("b"));
const rightThenDown = split("horizontal", split("vertical", leaf("a"), leaf("c")), leaf("b"));

beforeEach(() => { lifecycle.mounts.clear(); lifecycle.unmounts.clear(); });
afterEach(cleanup);

describe.each([
  ["in Studio", (node: React.ReactNode) => <StudioPaneChromeContext.Provider value={chrome}>{node}</StudioPaneChromeContext.Provider>],
  ["outside Studio", (node: React.ReactNode) => <>{node}</>],
])("PaneGrid keeps panes mounted %s", (_label, wrap) => {
  const grid = (tree: PaneNode, focused: string, zoomedPaneId?: string | null) => wrap(<PaneGrid paneTree={tree} theme={theme} focusedPaneId={focused} zoomedPaneId={zoomedPaneId} />);

  it("split right, then split down on the left pane, never remounts the existing panes", () => {
    const { rerender } = render(grid(one, "a"));
    rerender(grid(right, "b"));
    rerender(grid(rightThenDown, "c"));
    expect(lifecycle.unmounts.get("a") ?? 0).toBe(0);
    expect(lifecycle.unmounts.get("b") ?? 0).toBe(0);
    expect([lifecycle.mounts.get("a"), lifecycle.mounts.get("b"), lifecycle.mounts.get("c")]).toEqual([1, 1, 1]);
  });

  it("closing a pane unmounts only that pane", () => {
    const { rerender } = render(grid(rightThenDown, "c"));
    rerender(grid(right, "a"));
    expect(lifecycle.unmounts.get("c")).toBe(1);
    expect(lifecycle.unmounts.get("a") ?? 0).toBe(0);
    expect(lifecycle.unmounts.get("b") ?? 0).toBe(0);
  });

  it("zoom hides the other panes instead of unmounting them, and unzoom restores them", () => {
    const { rerender } = render(grid(rightThenDown, "a"));
    rerender(grid(rightThenDown, "a", "a"));
    const slotOf = (id: string) => screen.getByTestId(`pane-${id}`).closest("[data-pane-slot]") as HTMLElement;
    expect(slotOf("b")).toHaveStyle({ visibility: "hidden" });
    expect(slotOf("c")).toHaveStyle({ visibility: "hidden" });
    expect(slotOf("a")).not.toHaveStyle({ visibility: "hidden" });
    expect(slotOf("a").style.width).toBe("100%");
    rerender(grid(rightThenDown, "a", null));
    expect(slotOf("b")).not.toHaveStyle({ visibility: "hidden" });
    expect([...lifecycle.unmounts.values()]).toEqual([]);
    expect([lifecycle.mounts.get("a"), lifecycle.mounts.get("b"), lifecycle.mounts.get("c")]).toEqual([1, 1, 1]);
  });
});

describe("PaneGrid layout", () => {
  it("places panes from the tree's ratios and resizes them by dragging a divider", () => {
    const { container } = render(<PaneGrid paneTree={split("horizontal", leaf("a"), leaf("b"), 0.25)} theme={theme} focusedPaneId="a" />);
    const slotOf = (id: string) => screen.getByTestId(`pane-${id}`).closest("[data-pane-slot]") as HTMLElement;
    expect(slotOf("a").style.width).toBe("calc(25% - 2px)");
    expect(slotOf("b").style.left).toBe("calc(25% + 2px)");
    const gridRoot = container.firstElementChild as HTMLElement;
    gridRoot.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 500, right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.mouseDown(container.querySelector("[data-pane-divider]")!);
    fireEvent.mouseMove(document, { clientX: 600, clientY: 10 });
    fireEvent.mouseUp(document);
    expect(slotOf("a").style.width).toBe("calc(60% - 2px)");
    expect(slotOf("b").style.left).toBe("calc(60% + 2px)");
  });
});
