// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanvasWindow } from "../../shell/src/components/canvas/CanvasWindow";
import { DesktopWindow } from "../../shell/src/components/desktop/DesktopWindow";
import {
  BuiltinSurfaceRegistrationError,
  registerBuiltinSurface,
  resetBuiltinSurfacesForTests,
  type BuiltinSurfaceProps,
} from "../../shell/src/components/desktop/ws9-builtins";
import { resetWindowManagerLayoutPersistenceForTests, useWindowManager, type AppWindow } from "../../shell/src/hooks/useWindowManager";
import { resetCanvasTransformAnimation, useCanvasTransform } from "../../shell/src/hooks/useCanvasTransform";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode";

const socket = vi.hoisted(() => ({ send: vi.fn(), subscribe: vi.fn(() => () => undefined) }));
vi.mock("../../shell/src/hooks/useSocket", () => ({ useSocket: () => socket }));
vi.mock("../../shell/src/components/file-browser/FileResourceSharing", () => ({ FileResourceSharing: () => null }));
vi.mock("../../shell/src/components/terminal/TerminalApp", () => ({ TerminalApp: () => null }));
vi.mock("../../shell/src/components/file-browser/FileBrowser", () => ({ FileBrowser: () => null }));
vi.mock("../../shell/src/components/preview-window/PreviewWindow", () => ({ PreviewWindow: () => null }));
vi.mock("../../shell/src/components/ChatApp", () => ({ ChatApp: () => null }));
vi.mock("../../shell/src/lib/posthog-client", () => ({ capturePostHogEvent: vi.fn() }));

const brainWindow: AppWindow = {
  id: "brain", title: "Brain", path: "__brain__:inbox", x: 20, y: 30, width: 800, height: 600, minimized: false, zIndex: 1,
};

function BrainSurface(props: BuiltinSurfaceProps) {
  return <section aria-label="Brain surface" data-presentation={props.presentation} data-path={props.path}>Brain</section>;
}

const fetchCalls: string[] = [];

beforeEach(() => {
  resetBuiltinSurfacesForTests();
  resetWindowManagerLayoutPersistenceForTests();
  resetCanvasTransformAnimation();
  useCanvasTransform.setState({ zoom: 1, panX: 0, panY: 0, isAnimating: false, isScrolling: false, containerRect: { left: 0, top: 0, width: 1200, height: 800 } });
  useWindowManager.setState({ windows: [brainWindow], nextZ: 2, closedPaths: new Set(), closedLayouts: new Map(), focusedWindowId: brainWindow.id, fullscreenWindowId: null, appLaunchTimes: {} });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });
  fetchCalls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
    fetchCalls.push(String(url));
    return new Response("not found", { status: 404 });
  }));
});

afterEach(() => {
  cleanup();
  resetBuiltinSurfacesForTests();
  resetWindowManagerLayoutPersistenceForTests();
  vi.unstubAllGlobals();
});

function renderDesktopWindow() {
  useDesktopMode.setState({ mode: "desktop" });
  const noop = () => undefined;
  return render(<DesktopWindow win={brainWindow} dockPosition="bottom" fullscreenWindowId={null}
    interacting={false} minimizingIds={new Set()} onAnimateMinimize={noop} onCloseWindow={noop}
    onDragEnd={noop} onDragMove={noop} onDragStart={noop} onFocusWindow={noop} onOpenWindow={noop}
    onResizeInteractionChange={noop} onToggleFullscreen={noop} topInset={38} />);
}

describe("WS-9 built-in window registry", () => {
  it("renders a registered surface in Web Desktop and never asks AppViewer for /files/__brain__", () => {
    registerBuiltinSurface("__brain__", BrainSurface);
    renderDesktopWindow();
    expect(screen.getByLabelText("Brain surface").dataset).toMatchObject({ presentation: "desktop", path: "__brain__:inbox" });
    expect(fetchCalls.some((url) => url.includes("/files/__brain__"))).toBe(false);
  });

  it("renders the same surface in Web Canvas", () => {
    registerBuiltinSurface("__brain__", BrainSurface);
    useDesktopMode.setState({ mode: "canvas" });
    render(<CanvasWindow win={brainWindow} />);
    expect(screen.getByLabelText("Brain surface").dataset.presentation).toBe("canvas");
  });

  it("swaps in a surface that registers after the window mounted", () => {
    renderDesktopWindow();
    expect(screen.queryByLabelText("Brain surface")).toBeNull();
    act(() => { registerBuiltinSurface("__brain__", BrainSurface); });
    expect(screen.getByLabelText("Brain surface")).toBeTruthy();
  });

  it("refuses invalid and reserved paths, and unregisters only its own component", () => {
    expect(() => registerBuiltinSurface("brain", BrainSurface)).toThrow(BuiltinSurfaceRegistrationError);
    expect(() => registerBuiltinSurface("__chat__", BrainSurface)).toThrow(BuiltinSurfaceRegistrationError);
    const unregisterFirst = registerBuiltinSurface("__discover__", BrainSurface);
    const Other = () => <p>Other</p>;
    registerBuiltinSurface("__discover__", Other);
    unregisterFirst();
    useWindowManager.setState({ windows: [{ ...brainWindow, path: "__discover__" }] });
    useDesktopMode.setState({ mode: "canvas" });
    render(<CanvasWindow win={{ ...brainWindow, path: "__discover__" }} />);
    expect(screen.getByText("Other")).toBeTruthy();
  });
});
