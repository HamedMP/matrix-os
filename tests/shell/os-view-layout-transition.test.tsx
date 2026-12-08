// @vitest-environment jsdom
// Outcome: each OS view keeps its own window positions across a Studio round trip.
// Faults detected: Desktop forgetting its positions when Studio unmounts it (it kept Canvas positions);
// a remount replaying an old transition over the current geometry.
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWindowManager } from "../../shell/src/hooks/useWindowManager";
import { resetOsViewLayoutTransitionForTests, useOsViewLayoutTransition } from "../../shell/src/hooks/useOsViewLayoutTransition";
import type { DesktopMode } from "../../shell/src/stores/desktop-mode";

const win = (x: number) => ({ id: "w1", title: "Notes", path: "apps/notes/index.html", x, y: 40, width: 400, height: 300, minimized: false, zIndex: 1 });
const x = () => useWindowManager.getState().windows[0]!.x;

beforeEach(() => {
  resetOsViewLayoutTransitionForTests();
  useWindowManager.setState({ windows: [win(100)], focusedWindowId: "w1" });
});
afterEach(cleanup);

describe("OS view layout memory across a Studio round trip", () => {
  it("returning to Desktop after Canvas and Studio restores Desktop positions", () => {
    const view = renderHook(({ mode, prev }: { mode: DesktopMode; prev: DesktopMode | null }) => useOsViewLayoutTransition(mode, prev, vi.fn()), { initialProps: { mode: "desktop" as DesktopMode, prev: null as DesktopMode | null } });
    view.rerender({ mode: "canvas", prev: "desktop" });
    useWindowManager.setState({ windows: [win(900)] }); // moved on Canvas
    view.unmount(); // Studio replaces Desktop
    renderHook(() => useOsViewLayoutTransition("desktop", "canvas", vi.fn())); // leaving Studio for Desktop
    expect(x()).toBe(100);
  });

  it("a remount without a view change leaves the geometry alone", () => {
    const view = renderHook(({ mode, prev }: { mode: DesktopMode; prev: DesktopMode | null }) => useOsViewLayoutTransition(mode, prev, vi.fn()), { initialProps: { mode: "desktop" as DesktopMode, prev: null as DesktopMode | null } });
    view.rerender({ mode: "canvas", prev: "desktop" });
    view.rerender({ mode: "desktop", prev: "canvas" });
    useWindowManager.setState({ windows: [win(250)] }); // moved on Desktop
    view.unmount();
    renderHook(() => useOsViewLayoutTransition("desktop", "canvas", vi.fn())); // Desktop -> Studio -> Desktop
    expect(x()).toBe(250);
  });
});
