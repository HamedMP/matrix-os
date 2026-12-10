// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { registerWs9Routes } from "../../packages/gateway/src/server/ws9-routes.js";
import { resetWs9FlagsCacheForTests } from "../../packages/ui/src/desktop/ws9-flags";
import { CanvasWindow } from "../../shell/src/components/canvas/CanvasWindow";
import { DesktopWindow } from "../../shell/src/components/desktop/DesktopWindow";
import { resetWindowManagerLayoutPersistenceForTests, useWindowManager, type AppWindow } from "../../shell/src/hooks/useWindowManager";
import { resetCanvasTransformAnimation, useCanvasTransform } from "../../shell/src/hooks/useCanvasTransform";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode";
import { requestBrowserUrl } from "../../packages/ui/src/browser-runs/run-focus.js";

const socket = vi.hoisted(() => ({ connected: true, send: vi.fn(), subscribe: vi.fn(() => () => undefined) }));
vi.mock("../../shell/src/hooks/useSocket", () => ({ useSocket: () => socket }));
vi.mock("../../shell/src/components/terminal/TerminalApp", () => ({ TerminalApp: () => null }));
vi.mock("../../shell/src/components/file-browser/FileBrowser", () => ({ FileBrowser: () => null }));
vi.mock("../../shell/src/components/preview-window/PreviewWindow", () => ({ PreviewWindow: () => null }));
vi.mock("../../shell/src/components/ChatApp", () => ({ ChatApp: () => null }));
vi.mock("../../shell/src/lib/posthog-client", () => ({ capturePostHogEvent: vi.fn() }));
// The KasmVNC stream itself is outside this layer; a marker shows where it mounts.
vi.mock("../../shell/src/components/RemoteBrowserView", () => ({
  RemoteBrowserView: ({ surface }: { surface: string }) => <p data-remote-browser={surface}>remote</p>,
}));

const browserWindow: AppWindow = { id: "browser", title: "Browser", path: "__browser__", x: 0, y: 0, width: 900, height: 600, minimized: false, zIndex: 1 };
const requested: string[] = [];

function serveFlags(flags: string) {
  const app = new Hono();
  registerWs9Routes(app, { env: { MATRIX_FLAGS: flags } });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    requested.push(url.pathname);
    return app.request(`${url.pathname}${url.search}`);
  }));
}

function renderDesktop() {
  useDesktopMode.setState({ mode: "desktop" });
  const noop = () => undefined;
  render(<DesktopWindow win={browserWindow} dockPosition="bottom" fullscreenWindowId={null}
    interacting={false} minimizingIds={new Set()} onAnimateMinimize={noop} onCloseWindow={noop}
    onDragEnd={noop} onDragMove={noop} onDragStart={noop} onFocusWindow={noop} onOpenWindow={noop}
    onResizeInteractionChange={noop} onToggleFullscreen={noop} topInset={38} />);
}

beforeEach(() => {
  requested.length = 0;
  resetWs9FlagsCacheForTests();
  resetWindowManagerLayoutPersistenceForTests();
  resetCanvasTransformAnimation();
  window.localStorage.clear();
  useCanvasTransform.setState({ zoom: 1, panX: 0, panY: 0, isAnimating: false, isScrolling: false, containerRect: { left: 0, top: 0, width: 1200, height: 800 } });
  useWindowManager.setState({ windows: [browserWindow], nextZ: 2, closedPaths: new Set(), closedLayouts: new Map(), focusedWindowId: browserWindow.id, fullscreenWindowId: null, appLaunchTimes: {} });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// ui-review on 0868ec9b56: a run's Open in Browser page that can't open here (its computer isn't this gateway's,
// is offline, or isn't streamed) left the Web Browser on its current page with no reason. Web says why, once, in
// the shared shell notification stack.
describe("WS-9 Web Browser · Open in Browser that can't open", () => {
  it("says why in the shell notification stack instead of doing nothing", async () => {
    serveFlags("all");
    requestBrowserUrl("https://example.com/booking/confirmed", "computer:qa-laptop");
    renderDesktop();
    await waitFor(() => expect(document.querySelector("[data-browser-app='web']")).toBeTruthy());
    const notice = await screen.findByRole("status", { name: "That computer isn't available, so the page didn't open." });
    expect(notice.textContent).toBe("That computer isn't available, so the page didn't open.");
  });
});
