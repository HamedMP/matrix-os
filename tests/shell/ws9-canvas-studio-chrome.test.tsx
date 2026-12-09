// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanvasToolbar, CanvasStudioBoardTools as CanvasStudioTools } from "../../shell/src/components/canvas/CanvasToolbar.js";
import { CanvasZoomControls } from "../../shell/src/components/canvas/CanvasStudioControls.js";
import { CanvasRenderer } from "../../shell/src/components/canvas/CanvasRenderer.js";
import { CanvasMinimap } from "../../shell/src/components/canvas/CanvasMinimap.js";
import { useDotGrid } from "../../shell/src/components/DotGrid.js";
import { useCanvasLabels } from "../../shell/src/stores/canvas-labels.js";
import { useCanvasSettings } from "../../shell/src/stores/canvas-settings.js";
import { useCanvasTransform } from "../../shell/src/hooks/useCanvasTransform.js";
import { useWindowManager } from "../../shell/src/hooks/useWindowManager.js";

const arrange = vi.hoisted(() => vi.fn());
vi.mock("../../shell/src/components/canvas/canvas-auto-arrange.js", () => ({ autoArrangeWindows: arrange }));
vi.mock("@/components/UserButton", () => ({ UserButton: () => <button>Account</button> }));
vi.mock("../../shell/src/components/onboarding/GettingStartedPopover.js", () => ({
  GettingStartedPopover: () => <button type="button">Getting started</button>,
}));

function resetStores() {
  arrange.mockClear();
  useDotGrid.setState({ enabled: true });
  useCanvasLabels.setState({ labels: [] });
  useCanvasSettings.setState({ navMode: "scroll", showTitles: true });
  useCanvasTransform.setState({
    zoom: 0.8,
    panX: 0,
    panY: 0,
    isAnimating: false,
    containerRect: { left: 0, top: 36, width: 1440, height: 864 },
  });
  useWindowManager.setState({ windows: [], focusedWindowId: null });
}

function openMenu(trigger: HTMLElement) {
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
}

describe("Web Canvas Studio chrome (Figma 8.6 3064:20248, studio_v2_ws9)", () => {
  beforeEach(() => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    resetStores();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps the top bar to the view switcher and shell controls when the Studio canvas is on", () => {
    render(<CanvasToolbar studio />);

    for (const name of ["Zoom out", "Zoom in", "Fit all", "Scroll to navigate", "Click and drag to navigate", "More canvas controls"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByRole("slider", { name: "Zoom level" })).toBeNull();
    expect(screen.getByRole("button", { name: "Getting started" })).toBeTruthy();
  });

  it("keeps today's top-bar canvas controls while the flag is off", () => {
    render(<CanvasToolbar />);
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Scroll to navigate" })).toBeTruthy();
  });

  it("puts the canvas tools in one bottom-centre toolbar in Figma order", () => {
    render(<CanvasStudioTools onOpenApps={vi.fn()} onAskMatrix={vi.fn()} onNewApp={vi.fn()} />);

    const toolbar = screen.getByRole("toolbar", { name: "Canvas tools" });
    const names = within(toolbar).getAllByRole("button").map((button) => button.getAttribute("aria-label"));
    expect(names).toEqual(["Select", "Board", "Add text label", "New app", "Apps", "Ask Matrix"]);
    expect(toolbar.className).toContain("bottom-5");
    expect(toolbar.className).toContain("-translate-x-1/2");
  });

  it("switches between select and pan from the first tool", () => {
    render(<CanvasStudioTools onOpenApps={vi.fn()} onAskMatrix={vi.fn()} onNewApp={vi.fn()} />);

    const select = screen.getByRole("button", { name: "Select" });
    expect(select.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(select);
    expect(useCanvasSettings.getState().navMode).toBe("grab");
    const pan = screen.getByRole("button", { name: "Pan" });
    expect(pan.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(pan);
    expect(useCanvasSettings.getState().navMode).toBe("scroll");
  });

  it("adds a text label at the centre of the visible board", () => {
    render(<CanvasStudioTools onOpenApps={vi.fn()} onAskMatrix={vi.fn()} onNewApp={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Add text label" }));
    const labels = useCanvasLabels.getState().labels;
    expect(labels).toHaveLength(1);
    const center = useCanvasTransform.getState().screenToCanvas(720, 36 + 432);
    expect(labels[0]).toMatchObject({ x: center.x, y: center.y });
  });

  it("routes New app, Apps and Ask Matrix to the Desktop's own actions", () => {
    const onNewApp = vi.fn();
    const onOpenApps = vi.fn();
    const onAskMatrix = vi.fn();
    render(<CanvasStudioTools onOpenApps={onOpenApps} onAskMatrix={onAskMatrix} onNewApp={onNewApp} />);

    fireEvent.click(screen.getByRole("button", { name: "New app" }));
    fireEvent.click(screen.getByRole("button", { name: "Apps" }));
    fireEvent.click(screen.getByRole("button", { name: "Ask Matrix" }));
    expect(onNewApp).toHaveBeenCalledOnce();
    expect(onOpenApps).toHaveBeenCalledOnce();
    expect(onAskMatrix).toHaveBeenCalledOnce();
  });

  it("keeps arrange, dot grid and app titles one click away in the Board menu", async () => {
    render(<CanvasStudioTools onOpenApps={vi.fn()} onAskMatrix={vi.fn()} onNewApp={vi.fn()} />);

    openMenu(screen.getByRole("button", { name: "Board" }));
    const menu = await screen.findByRole("menu", { name: "Board" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Arrange windows" }));
    expect(arrange).toHaveBeenCalledOnce();

    openMenu(screen.getByRole("button", { name: "Board" }));
    fireEvent.click(within(await screen.findByRole("menu", { name: "Board" })).getByRole("menuitemcheckbox", { name: "Show dot grid" }));
    expect(useDotGrid.getState().enabled).toBe(false);

    openMenu(screen.getByRole("button", { name: "Board" }));
    fireEvent.click(within(await screen.findByRole("menu", { name: "Board" })).getByRole("menuitemcheckbox", { name: "Show app titles" }));
    expect(useCanvasSettings.getState().showTitles).toBe(false);
  });

  // Fault (bugs/ws9-empty-web-canvas-hint-clipped.md): the hint sat in the zoomed content layer and
  // rendered half under the top bar. It must centre on the visible board, outside the pan/zoom transform.
  it.each([["Studio", true], ["today's", false]])("centres the empty hint on the visible board (%s canvas)", (_name, isStudio) => {
    render(<CanvasRenderer {...(isStudio ? { studio: { onNewApp: vi.fn(), onOpenApps: vi.fn(), onAskMatrix: vi.fn() } } : {})} />);
    const hint = screen.getByText(/No apps running/);
    let node: HTMLElement | null = hint;
    while (node) {
      expect(node.style.transform).not.toMatch(/scale|translate/);
      node = node.parentElement;
    }
    expect(hint.parentElement!.className).toMatch(/absolute inset-0 .*items-center .*justify-center/);
  });

  it("mounts the tools, zoom and minimap on the board only for the Studio canvas", () => {
    const studio = { onNewApp: vi.fn(), onOpenApps: vi.fn(), onAskMatrix: vi.fn() };
    const { unmount } = render(<CanvasRenderer studio={studio} />);

    expect(screen.getByRole("toolbar", { name: "Canvas tools" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Zoom" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Minimap" })).toBeTruthy();
    expect(screen.getByText(/No apps running/).className).toContain("text-muted-foreground");
    unmount();

    render(<CanvasRenderer />);
    expect(screen.queryByRole("toolbar", { name: "Canvas tools" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Zoom" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Minimap" })).toBeNull();
  });

  it("draws the minimap as a 180 x 110 card above the zoom pill", () => {
    render(<CanvasMinimap studio />);

    const minimap = screen.getByRole("region", { name: "Minimap" });
    expect(minimap.className).toContain("bottom-[60px]");
    expect(minimap.className).toContain("right-4");
    expect(minimap.style.width).toBe("180px");
    expect(minimap.style.height).toBe("110px");
    const canvas = minimap.querySelector("canvas");
    expect(canvas?.style.width).toBe("164px");
    expect(canvas?.style.height).toBe("94px");
    fireEvent.pointerEnter(canvas!);
    expect(canvas?.style.width).toBe("164px");
  });

  it("keeps today's hover-to-enlarge minimap while the flag is off", () => {
    const { container } = render(<CanvasMinimap />);
    const canvas = container.querySelector("canvas")!;
    expect(canvas.style.width).toBe("120px");
    fireEvent.pointerEnter(canvas);
    expect(canvas.style.width).toBe("280px");
  });

  it("shows zoom out, the zoom level, zoom in and fit at the bottom right", () => {
    useWindowManager.setState({
      windows: [{ id: "w1", title: "Files", path: "__file-browser__", x: 2000, y: 1000, width: 400, height: 300, zIndex: 1, minimized: false }],
    } as never);
    render(<CanvasZoomControls />);

    const zoom = screen.getByRole("group", { name: "Zoom" });
    expect(zoom.className).toContain("right-4");
    expect(zoom.className).toContain("bottom-4");
    const names = within(zoom).getAllByRole("button").map((button) => button.getAttribute("aria-label"));
    expect(names).toEqual(["Zoom out", "Reset zoom to 100%", "Zoom in", "Fit all"]);
    expect(within(zoom).getByRole("button", { name: "Reset zoom to 100%" }).textContent).toBe("80%");

    fireEvent.click(within(zoom).getByRole("button", { name: "Zoom in" }));
    expect(useCanvasTransform.getState().zoom).toBeGreaterThan(0.8);
    fireEvent.click(within(zoom).getByRole("button", { name: "Reset zoom to 100%" }));
    expect(useCanvasTransform.getState().zoom).toBe(1);
    fireEvent.click(within(zoom).getByRole("button", { name: "Zoom out" }));
    expect(useCanvasTransform.getState().zoom).toBeLessThan(1);
    fireEvent.click(within(zoom).getByRole("button", { name: "Fit all" }));
    const { panX, panY } = useCanvasTransform.getState();
    expect(panX).not.toBe(0);
    expect(panY).not.toBe(0);
  });
});
