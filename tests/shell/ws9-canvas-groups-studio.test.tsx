// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanvasGroupRect } from "../../shell/src/components/canvas/CanvasGroup.js";
import { DotGrid, useDotGrid } from "../../shell/src/components/DotGrid.js";
import { useCanvasGroups } from "../../shell/src/stores/canvas-groups.js";
import { useCanvasTransform } from "../../shell/src/hooks/useCanvasTransform.js";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode.js";
import { useWindowManager } from "../../shell/src/hooks/useWindowManager.js";

/**
 * Figma 8.6 `3064:20248` (C-1) and 8.9 (D-21): a Canvas group is a dashed frame with a label pill on
 * its top edge (name, then "N windows · computer"), and the board's dots use the theme's border colour.
 */
function windowAt(id: string, x: number) {
  return { id, title: id, path: `apps/${id}`, x, y: 100, width: 400, height: 300, minimized: false, zIndex: 1 };
}

beforeEach(() => {
  useWindowManager.setState({ windows: [windowAt("chat", 100), windowAt("terminal", 600)], focusedWindowId: null } as never);
  useCanvasGroups.setState({ groups: [{ id: "g1", label: "matrix-os · fix-ci", color: "#3b82f6", windowIds: ["chat", "terminal"], collapsed: false }] });
  useCanvasTransform.setState({ zoom: 1, panX: 0, panY: 0, isAnimating: false, containerRect: { left: 0, top: 36, width: 1440, height: 864 } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Canvas groups (Figma 8.6, studio_v2_ws9)", () => {
  it("labels the group with its name, window count and computer on a pill over the dashed frame", () => {
    const group = useCanvasGroups.getState().groups[0]!;
    const { container } = render(<CanvasGroupRect group={group} studio={{ computerName: "Main computer" }} />);

    const label = screen.getByRole("group", { name: "matrix-os · fix-ci" });
    expect(label.textContent).toContain("matrix-os · fix-ci");
    expect(label.textContent).toContain("2 windows · Main computer");
    expect(label.className).toContain("rounded-full");
    expect(label.className).toContain("-top-[13px]");
    const frame = container.querySelector("[data-canvas-group]") as HTMLElement;
    expect(frame.className).toContain("border-dashed");
    expect(frame.style.borderColor).toBe("");
  });

  it("says 1 window and leaves out an unknown computer", () => {
    useCanvasGroups.setState({ groups: [{ id: "g1", label: "kiki", color: "#3b82f6", windowIds: ["chat"], collapsed: false }] });
    render(<CanvasGroupRect group={useCanvasGroups.getState().groups[0]!} studio={{ computerName: null }} />);

    expect(screen.getByRole("group", { name: "kiki" }).textContent).toContain("1 window");
    expect(screen.getByRole("group", { name: "kiki" }).textContent).not.toContain("·  ");
  });

  it("moves every window of the group when its label is dragged, and can ungroup", () => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    const group = useCanvasGroups.getState().groups[0]!;
    render(<CanvasGroupRect group={group} studio={{ computerName: "Main computer" }} />);
    const label = screen.getByRole("group", { name: "matrix-os · fix-ci" });
    label.setPointerCapture = vi.fn();

    fireEvent.pointerDown(label, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(label, { clientX: 60, clientY: 30, pointerId: 1 });
    fireEvent.pointerUp(label, { pointerId: 1 });
    expect(useWindowManager.getState().windows.map((w) => [w.x, w.y])).toEqual([[150, 120], [650, 120]]);

    fireEvent.click(screen.getByRole("button", { name: "Ungroup matrix-os · fix-ci" }));
    expect(useCanvasGroups.getState().groups).toEqual([]);
  });

  it("keeps today's coloured group header while the flag is off", () => {
    const { container } = render(<CanvasGroupRect group={useCanvasGroups.getState().groups[0]!} />);
    expect((container.querySelector("[data-canvas-group]") as HTMLElement).style.borderColor).toBe("rgb(59, 130, 246)");
    expect(screen.queryByRole("group", { name: "matrix-os · fix-ci" })).toBeNull();
  });
});

describe("Canvas dots (D-21)", () => {
  function recordDots() {
    const fills: string[] = [];
    const context = {
      setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), arc: vi.fn(),
      fill: () => fills.push(String(context.fillStyle)),
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
      fillStyle: "" as unknown, globalAlpha: 1,
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
    vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(120);
    vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(80);
    vi.stubGlobal("ResizeObserver", class { constructor(private cb: () => void) {} observe() { this.cb(); } disconnect() {} });
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 1; });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    return fills;
  }

  beforeEach(() => {
    useDesktopMode.setState({ mode: "canvas" });
    useDotGrid.setState({ enabled: true });
  });

  it("paints the dots in the theme's border colour on the Studio canvas", () => {
    const fills = recordDots();
    const { container } = render(<DotGrid studio />);
    const canvas = container.querySelector("canvas")!;
    expect(canvas.className).toContain("text-border");
    act(() => { window.dispatchEvent(new Event("resize")); });

    expect(fills.length).toBeGreaterThan(0);
    expect(new Set(fills)).toEqual(new Set([getComputedStyle(canvas).color]));
  });

  it("keeps today's violet dots while the flag is off", () => {
    const fills = recordDots();
    render(<DotGrid />);
    act(() => { window.dispatchEvent(new Event("resize")); });

    expect(fills.length).toBeGreaterThan(0);
    expect(fills.every((fill) => fill.startsWith("rgba(140, 130, 160"))).toBe(true);
  });
});
