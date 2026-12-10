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
import { bindBrowserRunsClient, createBrowserRunsFixtureClient } from "../../packages/ui/src/browser-runs/index.js";
import { focusBrowserRun } from "../../packages/ui/src/browser-runs/run-focus.js";
import { WebTabSurface } from "../../shell/src/components/studio/WebTabSurfaces";
import "../../shell/src/components/browser-app/register";

const socket = vi.hoisted(() => ({ connected: true, send: vi.fn(), subscribe: vi.fn(() => () => undefined) }));
vi.mock("../../shell/src/hooks/useSocket", () => ({ useSocket: () => socket }));
vi.mock("../../shell/src/components/terminal/TerminalApp", () => ({ TerminalApp: () => null }));
vi.mock("../../shell/src/components/file-browser/FileBrowser", () => ({ FileBrowser: () => null }));
vi.mock("../../shell/src/components/preview-window/PreviewWindow", () => ({ PreviewWindow: () => null }));
vi.mock("../../shell/src/components/ChatApp", () => ({ ChatApp: () => null }));
vi.mock("../../shell/src/lib/posthog-client", () => ({ capturePostHogEvent: vi.fn() }));
vi.mock("../../shell/src/components/system-activity/ActivityMonitorApp", () => ({ ActivityMonitorApp: () => null }));
vi.mock("../../shell/src/components/studio/WebChatSurface", () => ({ WebChatSurface: () => null }));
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

describe("WS-9 C1 Browser app on the web", () => {
  it("opens __browser__ as the Browser app in Web Desktop, streamed, never through AppViewer", async () => {
    serveFlags("all");
    renderDesktop();
    await waitFor(() => expect(document.querySelector("[data-browser-app='web']")).toBeTruthy());
    await waitFor(() => expect(document.querySelector("[data-remote-browser='browser']")).toBeTruthy());
    expect(screen.getByRole("note").textContent).toContain("streamed from Main computer");
    expect(requested.some((path) => path.startsWith("/files/__browser__"))).toBe(false);
  });

  it("renders the same Browser app in Web Canvas", async () => {
    serveFlags("all");
    useDesktopMode.setState({ mode: "canvas" });
    render(<CanvasWindow win={browserWindow} />);
    await waitFor(() => expect(document.querySelector("[data-browser-app='web']")).toBeTruthy());
  });

  it("watches the computer's agent tabs on Web Desktop and Web Canvas (C4)", async () => {
    serveFlags("all");
    renderDesktop();
    await waitFor(() => expect(document.querySelector("[data-remote-browser='browser']")).toBeTruthy());
    await waitFor(() => expect(requested).toContain("/api/ws9/browser/agent-tabs"));
    cleanup();
    requested.length = 0;
    useDesktopMode.setState({ mode: "canvas" });
    render(<CanvasWindow win={browserWindow} />);
    await waitFor(() => expect(requested).toContain("/api/ws9/browser/agent-tabs"));
  });

  it("keeps today's streamed view when the flag is off", async () => {
    serveFlags("studio_v2");
    renderDesktop();
    await waitFor(() => expect(requested).toContain("/api/ws9/flags"));
    expect(document.querySelector("[data-remote-browser='browser']")).toBeTruthy();
    expect(document.querySelector("[data-browser-app]")).toBeNull();
  });

  // #28e 84.4 on QA: a run card's Open window (and Take control) names the run and opens __browser__. Electron's
  // Browser shows that run's window (FollowedRunGate); the Web Browser ignored it and showed its streamed view.
  it("shows the run a card's Open window names, on Web Desktop and Web Canvas (84.4)", async () => {
    serveFlags("all");
    const unbind = bindBrowserRunsClient(createBrowserRunsFixtureClient({ now: () => new Date("2026-12-09T10:00:00.000Z") }));
    try {
      focusBrowserRun("run-flights");
      renderDesktop();
      await waitFor(() => expect(document.querySelector("[data-followed-run='run-flights']")).toBeTruthy(), { timeout: 3000 });
      expect(screen.getByRole("button", { name: "Back to your tabs" })).toBeTruthy();
      cleanup();
      useDesktopMode.setState({ mode: "canvas" });
      render(<CanvasWindow win={browserWindow} />);
      await waitFor(() => expect(document.querySelector("[data-followed-run='run-flights']")).toBeTruthy(), { timeout: 3000 });
    } finally {
      unbind();
    }
  });

  // #28f on QA: Web Studio's Browser tab still rendered AppViewer's streamed view, never the Browser app, so Open
  // window (84.4) showed 'Browser unavailable' there while Web Desktop and Web Canvas followed the run.
  it("shows the run Open window names in a Web Studio Browser tab too (84.4)", async () => {
    serveFlags("all");
    const unbind = bindBrowserRunsClient(createBrowserRunsFixtureClient({ now: () => new Date("2026-12-09T10:00:00.000Z") }));
    try {
      focusBrowserRun("run-flights");
      render(<WebTabSurface win={browserWindow} active />);
      await waitFor(() => expect(document.querySelector("[data-followed-run='run-flights']")).toBeTruthy(), { timeout: 3000 });
      expect(document.querySelector("[data-builtin-surface='__browser__']")).toBeTruthy();
    } finally {
      unbind();
    }
  });
});
