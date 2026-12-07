// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import React from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Desktop } from "../../shell/src/components/Desktop.js";
import type { useDesktopMode } from "../../shell/src/stores/desktop-mode.js";
import type { useWindowManager, AppWindow } from "../../shell/src/hooks/useWindowManager.js";
import { createShellQueryClient } from "../../shell/src/api/query-client.js";

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ userId: null }),
  useUser: () => ({ user: null }),
  useOrganization: () => ({ organization: null }),
  useOrganizationList: () => ({ isLoaded: false, setActive: undefined }),
}));

const { terminalRender } = vi.hoisted(() => ({
  terminalRender: vi.fn(() => <div>Terminal content</div>),
}));

vi.mock("../../shell/src/hooks/useFileWatcher.js", () => ({
  useFileWatcher: () => undefined,
}));

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({
  TerminalApp: terminalRender,
}));

vi.mock("../../shell/src/components/AppViewer.js", () => ({
  AppViewer: () => <div>App content</div>,
}));

vi.mock("../../shell/src/components/file-browser/FileBrowser.js", () => ({
  FileBrowser: () => null,
}));

vi.mock("../../shell/src/components/preview-window/PreviewWindow.js", () => ({
  PreviewWindow: () => null,
}));

vi.mock("../../shell/src/components/system-activity/ActivityMonitorApp.js", () => ({
  ActivityMonitorApp: () => null,
}));

vi.mock("../../shell/src/components/MissionControl.js", () => ({
  MissionControl: () => null,
}));

vi.mock("../../shell/src/components/DotGrid.js", () => ({
  DotGrid: () => null,
}));

vi.mock("../../shell/src/components/Settings.js", () => ({
  Settings: () => null,
}));

vi.mock("../../shell/src/components/organization/OrganizationSwitcher", () => ({
  OrganizationSwitcher: () => null,
}));

vi.mock("../../shell/src/components/canvas/CanvasRenderer.js", () => ({
  CanvasRenderer: () => null,
}));

vi.mock("../../shell/src/components/canvas/CanvasToolbar.js", () => ({
  CanvasToolbar: () => null,
}));

vi.mock("../../shell/src/components/VocalPanel.js", () => ({
  VocalPanel: () => null,
}));

vi.mock("../../shell/src/components/UserButton.js", () => ({
  UserButton: () => null,
}));

vi.mock("../../shell/src/components/ConnectionIndicator.js", () => ({
  ConnectionIndicator: () => null,
}));

vi.mock("../../shell/src/components/ChatApp.js", () => ({
  ChatApp: () => null,
}));

vi.mock("../../shell/src/components/RuntimeIdentityBanner.js", () => ({
  RuntimeIdentityBanner: () => null,
}));

const terminalWindow: AppWindow = {
  id: "win-terminal",
  title: "Terminal",
  path: "__terminal__",
  x: 40,
  y: 50,
  width: 900,
  height: 620,
  minimized: false,
  zIndex: 10,
  terminalLayoutId: "term-layout_fedcba9876543210fedcba9876543210",
};

const appWindow: AppWindow = {
  ...terminalWindow,
  id: "win-app",
  title: "Notes",
  path: "apps/notes/index.html",
};

function jsonResponse(body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  }));
}

function createMemoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

type DesktopComponentType = typeof Desktop;
type DesktopModeStore = typeof useDesktopMode;
type WindowManagerStore = typeof useWindowManager;

let DesktopComponent: DesktopComponentType;
let VisibilityProvider: typeof import("@matrix-os/ui").GettingStartedVisibilityProvider;
let desktopModeStore: DesktopModeStore;
let windowManagerStore: WindowManagerStore;
let queryClient: QueryClient;

function renderDesktop() {
  return render(
    <VisibilityProvider scope="fullscreen-test">
    <QueryClientProvider client={queryClient}>
      <DesktopComponent />
    </QueryClientProvider>
    </VisibilityProvider>,
  );
}

function resetStores(win: AppWindow, fullscreenWindowId: string | null = win.id) {
  desktopModeStore.setState({
    mode: "desktop",
    previousMode: null,
    _hydrated: true,
  });
  windowManagerStore.setState({
    windows: [win],
    nextZ: 11,
    closedPaths: new Set(),
    closedLayouts: new Map(),
    focusedWindowId: win.id,
    fullscreenWindowId,
    canvasFullscreenWindowId: null,
    desktopMaximizedWindowIds: [],
    desktopHiddenWindowIds: [],
    desktopRestoreTabId: null,
    workspaceScope: null,
  });
}

describe("Desktop terminal fullscreen chrome", () => {
  beforeEach(async () => {
    vi.resetModules();
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    Object.defineProperty(window, "localStorage", {
      value: storage,
      configurable: true,
    });
    terminalRender.mockClear();
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/settings/onboarding-status")) return jsonResponse({ complete: true });
      if (url.includes("/api/layout")) return jsonResponse({ windows: [] });
      if (url.includes("/files/system/modules.json")) return jsonResponse([]);
      if (url.includes("/api/apps")) return jsonResponse([]);
      return jsonResponse({});
    }));
    DesktopComponent = (await import("../../shell/src/components/Desktop.js")).Desktop;
    VisibilityProvider = (await import("@matrix-os/ui")).GettingStartedVisibilityProvider;
    desktopModeStore = (await import("../../shell/src/stores/desktop-mode.js")).useDesktopMode;
    windowManagerStore = (await import("../../shell/src/hooks/useWindowManager.js")).useWindowManager;
    queryClient = createShellQueryClient();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows no exit pill for a fullscreen terminal in Canvas mode (header stays instead)", async () => {
    resetStores(terminalWindow);

    renderDesktop();

    await screen.findByText("Terminal content");
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Exit fullscreen" })).toBeNull();
    });
  });

  it("shows no exit pill for a fullscreen app window in Canvas mode (header stays instead)", async () => {
    resetStores(appWindow);

    renderDesktop();

    await screen.findByText("App content");
    // Canvas windows keep their header (with traffic lights) when maximized,
    // so the floating exit pill is gone.
    expect(screen.queryByRole("button", { name: "Exit fullscreen" })).toBeNull();
  });

  it("shows no global exit pill in Canvas mode (the window's own header handles exit)", async () => {
    resetStores(appWindow);
    desktopModeStore.setState({ mode: "canvas", previousMode: null, _hydrated: true });
    windowManagerStore.setState({ fullscreenWindowId: null, canvasFullscreenWindowId: appWindow.id });

    renderDesktop();

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Exit fullscreen" })).toBeNull();
    });
  });

  it("lets the terminal-owned title bar double-click toggle window zoom", async () => {
    resetStores(terminalWindow, null);

    renderDesktop();

    await screen.findByText("Terminal content");
    const props = terminalRender.mock.lastCall?.[0] as {
      layoutId?: string;
      persistence?: string;
      windowControls?: {
        dragHandleProps?: {
          onDoubleClick?: () => void;
        };
      };
    };

    expect(props.layoutId).toBe(terminalWindow.terminalLayoutId);
    expect(props.persistence).toBe("durable");
    expect(props.windowControls?.dragHandleProps?.onDoubleClick).toEqual(expect.any(Function));

    act(() => {
      props.windowControls!.dragHandleProps!.onDoubleClick!();
    });

    expect(windowManagerStore.getState().fullscreenWindowId).toBe("win-terminal");
  });

  it("temporarily hides a maximized app and restores the same mounted window from Show desktop", async () => {
    resetStores(appWindow, null);
    renderDesktop();

    const content = await screen.findByText("App content");
    await waitFor(() => expect(windowManagerStore.getState().windows.some((win) => win.path === "__chat__")).toBe(true));
    const app = content.closest<HTMLElement>("[data-window-id]")!;
    fireEvent.click(within(app).getByRole("button", { name: "Fullscreen" }));
    expect(screen.getByRole("tab", { name: "Notes", selected: true })).toBeTruthy();
    const showDesktop = async () => {
      fireEvent.keyDown(screen.getByRole("tab", { name: "Desktop" }), { key: "Enter" });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Show desktop" }));
      await waitFor(() => expect(screen.queryByRole("menuitem", { name: "Show desktop" })).toBeNull());
    };

    await showDesktop();
    expect(windowManagerStore.getState()).toMatchObject({ fullscreenWindowId: null, desktopRestoreTabId: appWindow.id });
    expect(windowManagerStore.getState().getWindow(appWindow.id)).toMatchObject({ ...appWindow, zIndex: expect.any(Number) });
    expect(content).not.toBeVisible();
    expect(screen.getByRole("tab", { name: "Notes", selected: false })).toBeTruthy();

    await showDesktop();
    expect(windowManagerStore.getState().fullscreenWindowId).toBe(appWindow.id);
    expect(screen.getByRole("tab", { name: "Notes", selected: true })).toBeTruthy();
    expect(content).toBeVisible();
    expect(screen.getByText("App content")).toBe(content);
  });
});
