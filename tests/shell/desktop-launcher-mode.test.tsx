// @vitest-environment jsdom
import React from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultOsViewDocument, mergeOsViewStatePatch, type PatchOsViewStateRequest } from "@matrix-os/contracts";

import { DEFAULT_STUDIO_LAYOUT_PREFS } from "@matrix-os/contracts/studio";
import type { FeatureFlagListener } from "@matrix-os/ui/feature-flags";
import type { Desktop } from "../../shell/src/components/Desktop.js";
import type { useWindowManager } from "../../shell/src/hooks/useWindowManager.js";
import type { useDesktopConfigStore } from "../../shell/src/stores/desktop-config.js";
import type { useDesktopMode } from "../../shell/src/stores/desktop-mode.js";
import { createShellSnapshotScope, saveShellSnapshot } from "../../shell/src/lib/shell-snapshot-cache.js";
import { createShellQueryClient } from "../../shell/src/api/query-client.js";
import { appKeys, type ApiAppEntry } from "../../shell/src/api/apps.js";

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ userId: null }),
  useUser: () => ({ user: null }),
  useOrganization: () => ({ organization: null }),
  useOrganizationList: () => ({ isLoaded: false, setActive: undefined }),
}));

const studioFlagListeners = vi.hoisted(() => new Map<string, Set<FeatureFlagListener>>());
vi.mock("@/lib/posthog-client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/posthog-client")>();
  return { ...original, getShellFeatureFlagSource: () => ({
    subscribe(key: string, listener: FeatureFlagListener) {
      const listeners = studioFlagListeners.get(key) ?? new Set<FeatureFlagListener>();
      listeners.add(listener);
      studioFlagListeners.set(key, listeners);
      return () => listeners.delete(listener);
    },
  }) };
});

function studioFlag(key: "studio_v2" | "studio_v2_shell", value: boolean) {
  act(() => studioFlagListeners.get(key)?.forEach((listener) => listener(value)));
}

function studioAvailable() {
  studioFlag("studio_v2", true);
  studioFlag("studio_v2_shell", true);
}

function pressStudioShortcut() {
  fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true });
}

const fileWatcher = vi.hoisted(() => ({ callback: null as null | ((path: string, event: string) => void) }));
vi.mock("../../shell/src/hooks/useFileWatcher.js", () => ({
  useFileWatcher: (callback: (path: string, event: string) => void) => { fileWatcher.callback = callback; },
}));

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({
  TerminalApp: () => null,
}));

vi.mock("../../shell/src/components/AppViewer.js", () => ({
  AppViewer: () => null,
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

vi.mock("../../shell/src/components/AIButton.js", () => ({
  AIButton: () => null,
}));

vi.mock("../../shell/src/components/MissionControl.js", () => ({
  MissionControl: ({
    open,
    apps,
    onOpenApp,
    onClose,
    onAddToDesktop,
  }: {
    open: boolean;
    apps: Array<{ name: string; path: string }>;
    onOpenApp: (name: string, path: string) => void;
    onClose: () => void;
    onAddToDesktop: (path: string, bounds: { width: number; height: number }) => Promise<string>;
  }) => {
    const [contextApp, setContextApp] = React.useState<{ name: string; path: string } | null>(null);
    if (!open) return null;
    return (
      <div data-testid="launcher-destinations">
        {apps.map((app) => (
          <button
            key={app.path}
            type="button"
            onClick={() => onOpenApp(app.name, app.path)}
            onContextMenu={(event) => {
              event.preventDefault();
              setContextApp(app);
            }}
          >
            {app.name}
          </button>
        ))}
        {contextApp ? (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void onAddToDesktop(contextApp.path, { width: window.innerWidth, height: window.innerHeight })
                .then((result) => {
                  if (result === "added" || result === "already-present") onClose();
                });
            }}
          >
            Add {contextApp.name} to Desktop
          </button>
        ) : null}
      </div>
    );
  },
}));

vi.mock("../../shell/src/components/DotGrid.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../shell/src/components/DotGrid")>(),
  DotGrid: () => null,
}));

vi.mock("../../shell/src/components/Settings.js", () => ({
  Settings: ({ open, defaultSection, onOpenChange }: { open: boolean; defaultSection: string; onOpenChange: (open: boolean) => void }) => open ? (
    <section aria-label="Settings destination">
      <span>{defaultSection}</span>
      <button onClick={() => onOpenChange(false)}>Close Settings dialog</button>
    </section>
  ) : null,
}));

// Organization authentication is covered by organization-management-ui.test.tsx;
// launcher tests isolate host chrome without mounting a Clerk session.
vi.mock("../../shell/src/components/organization/OrganizationSwitcher", () => ({
  OrganizationSwitcher: () => null,
}));

vi.mock("../../shell/src/components/canvas/CanvasRenderer.js", () => ({
  CanvasRenderer: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

const canvasToolbarFixture = vi.hoisted(() => ({ actual: false }));
vi.mock("../../shell/src/components/canvas/CanvasToolbar.js", async (importOriginal) => {
  const { CanvasToolbar } = await importOriginal<typeof import("../../shell/src/components/canvas/CanvasToolbar")>();
  return { CanvasToolbar: (props: React.ComponentProps<typeof CanvasToolbar>) => canvasToolbarFixture.actual ? <CanvasToolbar {...props} /> : (
    <>
      <button type="button" data-testid="canvas-zoom-control">Zoom</button>
      <input data-testid="canvas-zoom-slider" aria-label="Canvas zoom" type="range" />
    </>
  ) };
});

vi.mock("../../shell/src/components/VocalPanel.js", () => ({
  VocalPanel: () => null,
}));

vi.mock("../../shell/src/components/UserButton.js", () => ({
  UserButton: () => null,
}));

vi.mock("../../shell/src/components/ConnectionIndicator.js", () => ({
  ConnectionIndicator: () => null,
}));

vi.mock("../../shell/src/components/AmbientClock.js", () => ({
  AmbientClock: () => null,
}));

vi.mock("../../shell/src/components/MenuBar.js", () => ({
  MenuBar: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../shell/src/components/ChatApp.js", () => ({
  ChatApp: () => null,
}));

vi.mock("../../shell/src/components/onboarding/ManualSetupStickers.js", () => ({
  ManualSetupStickers: () => null,
}));

vi.mock("../../shell/src/components/onboarding/GettingStartedPopover.js", () => ({
  GettingStartedPopover: () => null,
}));

vi.mock("../../shell/src/components/RuntimeIdentityBanner.js", () => ({
  RuntimeIdentityBanner: () => null,
}));

vi.mock("../../shell/src/components/developer/DeveloperModeDashboard.js", () => ({
  DeveloperModeDashboard: () => null,
}));

function jsonResponse(body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  }));
}

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

type DesktopComponentType = typeof Desktop;
type DesktopModeStore = typeof useDesktopMode;
type DesktopConfigStore = typeof useDesktopConfigStore;
type WindowManagerStore = typeof useWindowManager;

let DesktopComponent: DesktopComponentType;
let desktopModeStore: DesktopModeStore;
let desktopConfigStore: DesktopConfigStore;
let windowManagerStore: WindowManagerStore;
let resetLayoutPersistence: () => void;
let queryClient: QueryClient;

function renderDesktop(props: React.ComponentProps<DesktopComponentType> = {}) {
  return render(
    <QueryClientProvider client={queryClient}>
      <DesktopComponent {...props} />
    </QueryClientProvider>,
  );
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

function resetShellMode(mode: "canvas" | "desktop" | "dev", hydrated: boolean) {
  desktopModeStore.setState({
    mode,
    previousMode: null,
    _hydrated: hydrated,
  });
  desktopConfigStore.setState({
    dock: { position: "left", size: 56, iconSize: 40, autoHide: false },
    pinnedApps: [],
  });
  windowManagerStore.setState({
    windows: [],
    nextZ: 1,
    closedPaths: new Set(),
    closedLayouts: new Map(),
    focusedWindowId: null,
    fullscreenWindowId: null,
  });
}

describe("Desktop launcher dock button by mode", () => {
  beforeEach(async () => {
    vi.resetModules();
    studioFlagListeners.clear();
    canvasToolbarFixture.actual = false;
    vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "");
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    Object.defineProperty(window, "localStorage", {
      value: storage,
      configurable: true,
    });
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/settings/onboarding-status")) return jsonResponse({ complete: true });
      if (url.includes("/api/shell/bootstrap")) return jsonResponse({ layout: { windows: [] }, apps: [], modules: [] });
      return jsonResponse({});
    }));
    DesktopComponent = (await import("../../shell/src/components/Desktop.js")).Desktop;
    desktopModeStore = (await import("../../shell/src/stores/desktop-mode.js")).useDesktopMode;
    desktopConfigStore = (await import("../../shell/src/stores/desktop-config.js")).useDesktopConfigStore;
    (await import("../../shell/src/stores/desktop-config.js")).resetWebDesktopIconsRuntime();
    const windowManagerModule = await import("../../shell/src/hooks/useWindowManager.js");
    windowManagerStore = windowManagerModule.useWindowManager;
    resetLayoutPersistence = windowManagerModule.resetWindowManagerLayoutPersistenceForTests;
    queryClient = createShellQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false } });
  });

  afterEach(() => {
    // A module reset does not cancel the previous store's debounced save.
    resetLayoutPersistence();
    vi.useRealTimers();
    queryClient.clear();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(["desktop", "canvas"] as const)("keeps the saved %s on startup and reload while preserving Studio layout and open tabs", async (mode) => {
    const { WebViewHost } = await import("../../shell/src/components/studio/WebViewHost");
    const { useWebStudioShell, STUDIO_SHELL_STORAGE_KEY } = await import("../../shell/src/stores/studio/studio-shell");
    resetShellMode(mode, true);
    localStorage.setItem("matrix-os-desktop-mode", JSON.stringify({ version: 0, state: { mode } }));
    await act(async () => { await desktopModeStore.persist.rehydrate(); });
    windowManagerStore.getState().openWindow("Files", "__file-browser__", 70);
    const id = windowManagerStore.getState().focusedWindowId;
    localStorage.setItem(STUDIO_SHELL_STORAGE_KEY, JSON.stringify({ version: 0, state: {
      version: 1, active: true, lastNonStudioView: mode, layout: { ...DEFAULT_STUDIO_LAYOUT_PREFS, sidebarCollapsed: true },
    } }));
    await act(async () => { await useWebStudioShell.persist.rehydrate(); });
    const shell = <QueryClientProvider client={queryClient}><WebViewHost /></QueryClientProvider>;
    const first = render(shell);
    studioAvailable();
    expect(screen.queryByTestId("web-studio")).toBeNull();
    expect(desktopModeStore.getState().mode).toBe(mode);
    if (mode === "desktop") await screen.findByRole("tab", { name: "Desktop" });
    else await screen.findByTestId("canvas-zoom-control");
    pressStudioShortcut();
    await screen.findByTestId("web-studio");
    expect(useWebStudioShell.getState().layout.sidebarCollapsed).toBe(true);
    expect(windowManagerStore.getState().getWindow(id!)?.path).toBe("__file-browser__");
    act(() => useWebStudioShell.getState().setLayout({ sidebarWidth: 280 }));
    expect(JSON.parse(localStorage.getItem(STUDIO_SHELL_STORAGE_KEY)!).state.active).toBe(false);
    first.unmount();
    await act(async () => { await useWebStudioShell.persist.rehydrate(); });
    render(shell);
    studioAvailable();
    expect(screen.queryByTestId("web-studio")).toBeNull();
    expect(desktopModeStore.getState().mode).toBe(mode);
    expect(windowManagerStore.getState().getWindow(id!)?.path).toBe("__file-browser__");
  });

  it("keeps delayed Studio hydration inert and rejects ambient app routes", async () => {
    const { WebViewHost } = await import("../../shell/src/components/studio/WebViewHost");
    const { useWebStudioShell } = await import("../../shell/src/stores/studio/studio-shell");
    const { routeAppBridgeLaunch } = await import("../../shell/src/lib/builtin-apps");
    resetShellMode("desktop", true);
    const storage = useWebStudioShell.persist.getOptions().storage!;
    const write = vi.fn(storage.setItem);
    let release!: () => void;
    useWebStudioShell.persist.setOptions({ storage: { ...storage, setItem: write, getItem: () => new Promise((resolve) => {
      release = () => resolve({ state: { version: 1, active: true, lastNonStudioView: "canvas", layout: { ...DEFAULT_STUDIO_LAYOUT_PREFS, sidebarCollapsed: true } } });
    }) } });
    const hydrated = useWebStudioShell.persist.rehydrate();
    try {
      render(<QueryClientProvider client={queryClient}><WebViewHost launchAppPath="__studio__" /></QueryClientProvider>);
      studioAvailable();
      await screen.findByRole("tab", { name: "Desktop" });
      expect(write).not.toHaveBeenCalled();
      await act(async () => { release(); await hydrated; });
      expect(screen.queryByTestId("web-studio")).toBeNull();
      expect(useWebStudioShell.getState().layout.sidebarCollapsed).toBe(true);
      const openWindow = vi.fn();
      act(() => routeAppBridgeLaunch("Studio", "/files/__studio__", openWindow));
      expect(openWindow).not.toHaveBeenCalled();
      expect(screen.queryByTestId("web-studio")).toBeNull();
      expect(desktopModeStore.getState().mode).toBe("desktop");
    } finally {
      useWebStudioShell.persist.setOptions({ storage });
    }
  });

  it.each(["desktop", "canvas"] as const)("admits Studio from the real %s View picker or shortcut and requires fresh intent after owner or flag changes", async (mode) => {
    const { WebViewHost } = await import("../../shell/src/components/studio/WebViewHost");
    canvasToolbarFixture.actual = true;
    resetShellMode(mode, true);
    const view = (owner: string, session: string) => <QueryClientProvider client={queryClient}>
      <WebViewHost computerOwnerId={owner} sessionId={session} />
    </QueryClientProvider>;
    const mounted = render(view("owner-a", "session-a"));
    const menu = async () => {
      const trigger = mode === "desktop" ? await screen.findByRole("tab", { name: "Desktop" })
        : await screen.findByRole("button", { name: "Workspace view" });
      fireEvent.keyDown(trigger, { key: "Enter" });
      return within(await screen.findByRole("menu"));
    };
    let picker = await menu();
    expect(picker.queryByRole("menuitem", { name: "Studio view" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    studioFlag("studio_v2_shell", true);
    pressStudioShortcut();
    expect(screen.queryByTestId("web-studio")).toBeNull();
    studioFlag("studio_v2", true);
    expect(screen.queryByTestId("web-studio")).toBeNull();
    fireEvent.keyDown(window, { code: "Digit3", ctrlKey: true, metaKey: true, altKey: true });
    expect(screen.queryByTestId("web-studio")).toBeNull();
    picker = await menu();
    fireEvent.click(picker.getByRole("menuitem", { name: "Studio view" }));
    await screen.findByTestId("web-studio");

    mounted.rerender(view("owner-a", "session-b"));
    expect(screen.queryByTestId("web-studio")).toBeNull();
    pressStudioShortcut();
    await screen.findByTestId("web-studio");
    mounted.rerender(view("owner-b", "session-b"));
    expect(screen.queryByTestId("web-studio")).toBeNull();
    mounted.rerender(view("owner-a", "session-a"));
    expect(screen.queryByTestId("web-studio")).toBeNull();
    pressStudioShortcut();
    await screen.findByTestId("web-studio");
    studioFlag("studio_v2_shell", false);
    expect(screen.queryByTestId("web-studio")).toBeNull();
    pressStudioShortcut();
    studioFlag("studio_v2_shell", true);
    expect(screen.queryByTestId("web-studio")).toBeNull();
    pressStudioShortcut();
    await screen.findByTestId("web-studio");
  });

  it.each(["command", "canvas dock"])("opens agent setup from the %s after closing Connect Apps", async (entry) => {
    resetShellMode("canvas", true);
    renderDesktop();
    const openConnectApps = async () => {
      fireEvent.click(await screen.findByTestId("dock-tasks"));
      fireEvent.click(within(screen.getByTestId("launcher-destinations")).getByRole("button", { name: "Connect Apps" }));
    };
    await openConnectApps();
    const destination = await screen.findByRole("region", { name: "Settings destination" });
    expect(destination.textContent).toContain("integrations");
    fireEvent.click(screen.getByRole("button", { name: "Close Settings dialog" }));

    const commandStore = (await import("../../shell/src/stores/commands.js")).useCommandStore;
    const toggle = () => {
      if (entry === "command") act(() => commandStore.getState().commands.get("action:open-settings")!.execute());
      else fireEvent.click(screen.getByTestId("dock-settings"));
    };
    toggle();
    expect(screen.getByRole("region", { name: "Settings destination" }).textContent).toContain("agents-providers");
    toggle();
    expect(screen.queryByRole("region", { name: "Settings destination" })).toBeNull();

    await openConnectApps();
    expect(screen.getByRole("region", { name: "Settings destination" }).textContent).toContain("integrations");
  });

  it("opens one Chat after normal startup and never reopens it after manual close or a presentation switch", async () => {
    resetShellMode("desktop", true);
    renderDesktop();
    await waitFor(() => expect(windowManagerStore.getState().windows.filter((w) => w.path === "__chat__")).toHaveLength(1));
    const chat = windowManagerStore.getState().windows.find((w) => w.path === "__chat__")!;
    act(() => windowManagerStore.getState().closeWindow(chat.id));
    act(() => desktopModeStore.setState({ mode: "canvas" }));
    await act(async () => { await Promise.resolve(); });
    expect(windowManagerStore.getState().windows.some((w) => w.path === "__chat__")).toBe(false);
  });

  it("waits for restoration and gives an explicit Terminal launch precedence", async () => {
    resetShellMode("desktop", true);
    const bootstrap = deferredResponse();
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => String(input).includes("/api/shell/bootstrap")
      ? bootstrap.promise : jsonResponse({})));
    renderDesktop({ launchAppPath: "__terminal__" });
    expect(windowManagerStore.getState().windows).toHaveLength(0);
    await act(async () => bootstrap.resolve(new Response(JSON.stringify({ layout: { windows: [{
      title: "Chat", path: "__chat__", x: 100, y: 100, width: 800, height: 600, state: "open",
    }] } }), { status: 200 })));
    await waitFor(() => expect(windowManagerStore.getState().windows.find((w) => w.id === windowManagerStore.getState().focusedWindowId)?.path).toBe("__terminal__"));
  });

  it.each([undefined, "shared_scope"])("completes an explicit Terminal launch after early navigation while restoring (shared=%s)", async (sharedTerminalScopeId) => {
    resetShellMode("desktop", true);
    const bootstrap = deferredResponse();
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => String(input).includes("/api/shell/bootstrap")
      ? bootstrap.promise : jsonResponse({})));
    renderDesktop({ launchAppPath: "__terminal__", sharedTerminalScopeId });
    act(() => windowManagerStore.getState().openWindow("Files", "__file-browser__", 70));
    const files = windowManagerStore.getState().windows[0]!;
    await act(async () => bootstrap.resolve(new Response(JSON.stringify({ layout: { windows: [] } }), { status: 200 })));
    await waitFor(() => expect(windowManagerStore.getState().windows.some((w) => w.path === "__terminal__"
      && w.sharedTerminalScopeId === sharedTerminalScopeId)).toBe(true));
    const terminal = windowManagerStore.getState().windows.find((w) => w.path === "__terminal__")!;
    expect(windowManagerStore.getState().focusedWindowId).toBe(terminal.id);
    expect(windowManagerStore.getState().windows.some((w) => w.path === "__chat__")).toBe(false);
    act(() => windowManagerStore.getState().closeWindow(terminal.id));
    act(() => desktopModeStore.setState({ mode: "canvas" }));
    await act(async () => { await Promise.resolve(); });
    expect(windowManagerStore.getState().windows).toEqual([files]);
  });

  it.each([false, true])("does not refocus or rewrite an existing Chat (minimized=%s)", async (minimized) => {
    resetShellMode("desktop", true);
    windowManagerStore.getState().openWindow("Chat", "__chat__", 70);
    const chat = windowManagerStore.getState().windows[0]!;
    if (minimized) windowManagerStore.getState().minimizeWindow(chat.id);
    windowManagerStore.getState().openWindow("Terminal", "__terminal__", 70);
    const before = windowManagerStore.getState();
    renderDesktop();
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/api/os-view-state"), expect.anything()));
    await act(async () => { await Promise.resolve(); });
    expect(windowManagerStore.getState().windows.find((w) => w.id === chat.id)).toEqual(before.windows.find((w) => w.id === chat.id));
    expect(windowManagerStore.getState().focusedWindowId).toBe(before.focusedWindowId);
  });

  it("does not overwrite navigation or reopen Chat after a delayed saved layout arrives", async () => {
    resetShellMode("desktop", true);
    const bootstrap = deferredResponse();
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => String(input).includes("/api/shell/bootstrap")
      ? bootstrap.promise : jsonResponse({})));
    renderDesktop();
    act(() => windowManagerStore.getState().openWindow("Terminal", "__terminal__", 70));
    const terminal = windowManagerStore.getState().windows[0]!;
    await act(async () => bootstrap.resolve(new Response(JSON.stringify({ layout: { windows: [{
      title: "Chat", path: "__chat__", x: 100, y: 100, width: 800, height: 600, state: "open",
    }] } }), { status: 200 })));
    await act(async () => { await Promise.resolve(); });
    expect(windowManagerStore.getState().windows).toEqual([terminal]);
    expect(windowManagerStore.getState().focusedWindowId).toBe(terminal.id);
  });

  it("does not reopen a manually closed Chat when bootstrap reloads", async () => {
    resetShellMode("desktop", true);
    renderDesktop();
    await waitFor(() => expect(windowManagerStore.getState().windows.some((w) => w.path === "__chat__")).toBe(true));
    const chat = windowManagerStore.getState().windows.find((w) => w.path === "__chat__")!;
    act(() => windowManagerStore.getState().closeWindow(chat.id));
    await act(async () => fileWatcher.callback?.("system/modules.json", "change"));
    expect(windowManagerStore.getState().windows.some((w) => w.path === "__chat__")).toBe(false);
  });

  it("rejects stale bootstrap completion when the runtime entry changes", async () => {
    resetShellMode("desktop", true);
    const previous = deferredResponse();
    let bootstrapCalls = 0;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => String(input).includes("/api/shell/bootstrap")
      ? ++bootstrapCalls === 1 ? previous.promise : jsonResponse({ layout: { windows: [] } })
      : jsonResponse({})));
    const primary = createShellSnapshotScope({ userId: "user_123", pathname: "/vm/primary" });
    const preview = createShellSnapshotScope({ userId: "user_123", pathname: "/vm/preview" });
    const view = renderDesktop({ cacheScope: primary });
    view.rerender(<QueryClientProvider client={queryClient}><DesktopComponent cacheScope={preview} /></QueryClientProvider>);
    await waitFor(() => expect(windowManagerStore.getState().windows.some((w) => w.path === "__chat__")).toBe(true));
    const before = windowManagerStore.getState().windows;
    await act(async () => previous.resolve(new Response(JSON.stringify({ layout: { windows: [{
      title: "Terminal", path: "__terminal__", x: 50, y: 50, width: 800, height: 600, state: "open",
    }] } }), { status: 200 })));
    expect(windowManagerStore.getState().windows).toEqual(before);
  });

  it("opens a saved closed Chat on a fresh runtime entry", async () => {
    resetShellMode("desktop", true);
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => String(input).includes("/api/shell/bootstrap")
      ? jsonResponse({ layout: { windows: [{ title: "Chat", path: "__chat__", x: 180, y: 140, width: 800, height: 600, state: "closed" }] } })
      : jsonResponse({})));
    renderDesktop();
    await waitFor(() => expect(windowManagerStore.getState().windows.filter((w) => w.path === "__chat__")).toHaveLength(1));
    expect(windowManagerStore.getState().windows.find((w) => w.path === "__chat__")).toMatchObject({ x: 180, width: 800, height: 600 });
  });

  it("keeps the launcher visible in canvas mode even before mode hydration completes", async () => {
    resetShellMode("canvas", false);

    renderDesktop();

    expect(await screen.findByTestId("dock-tasks")).toBeTruthy();
  });

  it("contains Canvas controls in one non-shrinking toolbar row", async () => {
    resetShellMode("canvas", true);

    renderDesktop();

    const toolbar = await screen.findByTestId("canvas-toolbar");
    expect(toolbar.className).toContain("shrink-0");
    expect(toolbar.className).toContain("items-center");
    expect(screen.getByTestId("canvas-zoom-control").parentElement).toBe(toolbar);
    expect(screen.getByTestId("canvas-zoom-slider").parentElement).toBe(toolbar);
  });

  it("keeps the launcher visible in developer mode", async () => {
    resetShellMode("dev", true);

    renderDesktop();

    await waitFor(() => {
      expect(screen.getByTestId("dock-tasks")).toBeTruthy();
      expect(screen.getByTestId("dock-settings")).toBeTruthy();
    });
  });

  it("shows and launches Chat as the first canonical app in Desktop mode", async () => {
    resetShellMode("desktop", true);

    renderDesktop();

    const desktopApps = await screen.findByRole("navigation", { name: "Desktop apps" });
    await waitFor(() => {
      expect(Array.from(desktopApps.querySelectorAll("button")).map(
        (button) => button.getAttribute("aria-label"),
      ).slice(0, 4)).toEqual(["Chat", "Terminal", "Files", "Editor"]);
    });
    fireEvent.doubleClick(screen.getByRole("button", { name: "Chat" }));
    expect(windowManagerStore.getState().windows.find((windowRecord) => windowRecord.path === "__chat__"))
      .toMatchObject({ title: "Chat", path: "__chat__" });
  });

  it("switches Web Desktop to Web Canvas and back from the app launcher without closing apps", async () => {
    resetShellMode("desktop", true);
    renderDesktop();

    fireEvent.doubleClick(await screen.findByRole("button", { name: "Chat" }));
    const chatWindow = windowManagerStore.getState().windows.find(
      (windowRecord) => windowRecord.path === "__chat__",
    );
    expect(chatWindow).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Open App Launcher" }));
    fireEvent.click(await screen.findByRole("button", { name: "Web Canvas" }));
    expect(desktopModeStore.getState().mode).toBe("canvas");
    expect(windowManagerStore.getState().windows.find(
      (windowRecord) => windowRecord.path === "__chat__",
    )).toEqual(chatWindow);

    fireEvent.click(screen.getByTestId("dock-tasks"));
    fireEvent.click(await screen.findByRole("button", { name: "Web Desktop" }));
    expect(desktopModeStore.getState().mode).toBe("desktop");
    expect(windowManagerStore.getState().windows.find(
      (windowRecord) => windowRecord.path === "__chat__",
    )).toEqual(chatWindow);
  });

  it.each([false, true])("adds a generated app from the launcher without duplicating saved moved placements (moved=%s)", async (moved) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const sushi = {
      name: "Sushi Counter",
      path: moved ? "/files/apps/food/counter/index.html" : "/files/apps/sushi-counter/index.html",
      icon: "sushi-counter",
      slug: "sushi-counter",
    };
    const patches: PatchOsViewStateRequest[] = [];
    let revision = 1;
    let document = createDefaultOsViewDocument();
    const saved = { path: "apps/food/counter/index.html", x: 321, y: 147 };
    if (moved) document = { ...document, desktop: { ...document.desktop, icons: [saved] } };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/settings/onboarding-status")) return await jsonResponse({ complete: true });
      if (url.includes("/api/apps")) return await jsonResponse([sushi]);
      if (url.includes("/api/shell/bootstrap")) {
        return await jsonResponse({ layout: { windows: [] }, apps: [sushi], modules: [] });
      }
      if (url.includes("/api/os-view-state") && init?.method === "PATCH") {
        const mutation = JSON.parse(String(init.body)) as PatchOsViewStateRequest;
        expect(mutation.baseRevision).toBe(revision);
        patches.push(mutation);
        document = mergeOsViewStatePatch(document, mutation.patch);
        revision += 1;
        return await jsonResponse({
          revision,
          document,
          updatedAt: "2026-09-08T00:00:00.000Z",
        });
      }
      if (url.includes("/api/os-view-state")) {
        return await jsonResponse({
          revision,
          document,
          updatedAt: "2026-09-08T00:00:00.000Z",
        });
      }
      return await jsonResponse({});
    }));
    resetShellMode("desktop", true);
    if (moved) desktopConfigStore.getState().setDesktopIcons([saved]);

    renderDesktop();

    // Startup and its debounced save are separate async phases.
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(windowManagerStore.getState().windows).toContainEqual(expect.objectContaining({ path: "__chat__" }));
    expect(patches).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(patches).toHaveLength(1);
    vi.useRealTimers();
    expect(document.apps).toContainEqual(expect.objectContaining({ path: "__chat__", state: "open" }));

    fireEvent.click(await screen.findByRole("button", { name: "Open App Launcher" }));
    fireEvent.contextMenu(within(await screen.findByTestId("launcher-destinations")).getByRole("button", { name: "Sushi Counter" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add Sushi Counter to Desktop" }));

    await waitFor(() => expect(screen.queryByTestId("launcher-destinations")).toBeNull());
    expect(screen.getByRole("button", { name: "Sushi Counter" })).toBeTruthy();
    expect(patches).toHaveLength(moved ? 1 : 2);
    if (moved) {
      expect(document.desktop.icons).toEqual([saved]);
      expect(desktopConfigStore.getState().desktopIcons).toEqual([saved]);
      expect(screen.getAllByRole("button", { name: "Sushi Counter" })).toHaveLength(1);
    } else {
      expect(patches[1]).toEqual(expect.objectContaining({
        baseRevision: 2,
        patch: expect.objectContaining({
          desktop: expect.objectContaining({
            icons: expect.arrayContaining([
              expect.objectContaining({ path: "apps/sushi-counter/index.html" }),
            ]),
          }),
        }),
      }));
    }
    expect(document.apps).toContainEqual(expect.objectContaining({ path: "__chat__", state: "open" }));
  });

  it("opens the canonical Browser window from its Web Desktop command without external navigation", async () => {
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/settings/onboarding-status")) return jsonResponse({ complete: true });
      if (url.includes("/api/apps")) return jsonResponse([{
        name: "Browser", path: "/files/apps/browser/dist/index.html", icon: "browser", slug: "browser",
      }]);
      if (url.includes("/api/shell/bootstrap")) {
        return jsonResponse({
          layout: { windows: [] },
          apps: [{
            name: "Browser",
            path: "/files/apps/browser/dist/index.html",
            icon: "browser",
            slug: "browser",
          }],
          modules: [],
        });
      }
      return jsonResponse({});
    }));
    const openExternal = vi.spyOn(window, "open").mockImplementation(() => null);
    const commandStore = (await import("../../shell/src/stores/commands.js")).useCommandStore;
    resetShellMode("desktop", true);

    renderDesktop();

    const browserCommand = await waitFor(() => {
      const command = commandStore.getState().commands.get("app:__browser__");
      expect(command).toBeDefined();
      return command!;
    });
    act(() => browserCommand.execute());

    expect(openExternal).not.toHaveBeenCalled();
    expect(windowManagerStore.getState().windows.filter(windowRecord => windowRecord.path === "__browser__"))
      .toEqual([expect.objectContaining({ title: "Browser", path: "__browser__" })]);
    expect(windowManagerStore.getState().windows.some(
      (windowRecord) => windowRecord.path === "apps/browser/dist/index.html",
    )).toBe(false);
  });

  it("opens the canonical Browser window from a pinned Web Canvas app without external navigation", async () => {
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/settings/onboarding-status")) return jsonResponse({ complete: true });
      if (url.includes("/api/apps")) return jsonResponse([{
        name: "Browser", path: "/files/apps/browser/dist/index.html", icon: "browser", slug: "browser",
      }]);
      if (url.includes("/api/shell/bootstrap")) {
        return jsonResponse({
          layout: { windows: [] },
          apps: [{
            name: "Browser",
            path: "/files/apps/browser/dist/index.html",
            icon: "browser",
            slug: "browser",
          }],
          modules: [],
        });
      }
      return jsonResponse({});
    }));
    const openExternal = vi.spyOn(window, "open").mockImplementation(() => null);
    resetShellMode("canvas", true);

    renderDesktop();

    await waitFor(() => {
      expect(queryClient.getQueryData<ApiAppEntry[]>(appKeys.list())).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: "matrix-app:browser", ownerPath: "__browser__" }),
      ]));
    });
    act(() => desktopConfigStore.setState({ pinnedApps: ["__browser__"] }));
    const browserButtons = await screen.findAllByRole("button", { name: "Browser" });
    fireEvent.click(browserButtons.at(-1)!);

    expect(openExternal).not.toHaveBeenCalled();
    expect(windowManagerStore.getState().windows.filter(windowRecord => windowRecord.path === "__browser__"))
      .toEqual([expect.objectContaining({ title: "Browser", path: "__browser__" })]);
    expect(windowManagerStore.getState().windows.some(
      (windowRecord) => windowRecord.path === "apps/browser/dist/index.html",
    )).toBe(false);
  });

  it.each(["terminal", "chat", "activity-monitor"])("launches moved owner %s from the real Desktop catalog without replacing the shell tool", async slug => {
    const owner = { name: `Owner ${slug}`, slug, path: `/files/apps/tools/my-${slug}/index.html` };
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/settings/onboarding-status")) return jsonResponse({ complete: true });
      if (url.includes("/api/apps")) return jsonResponse([owner]);
      if (url.includes("/api/shell/bootstrap")) return jsonResponse({ layout: { windows: [] }, apps: [owner], modules: [] });
      return jsonResponse({});
    }));
    resetShellMode("desktop", true);
    renderDesktop();
    await waitFor(() => expect(queryClient.getQueryData<ApiAppEntry[]>(appKeys.list())).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: `matrix-app:${slug}` }),
    ])));
    fireEvent.click(screen.getByRole("button", { name: "Open App Launcher" }));
    const launcher = await screen.findByTestId("launcher-destinations");
    fireEvent.click(within(launcher).getByRole("button", { name: owner.name }));
    await waitFor(() => expect(windowManagerStore.getState().windows.filter(win => win.path === `matrix-app:${slug}`)).toHaveLength(1));
    expect(windowManagerStore.getState().windows.find(win => win.path === `matrix-app:${slug}`)?.title).toBe(owner.name);
  });

  it.each(["terminal", "chat", "activity-monitor", "workspace"])("preserves saved physical placement and manifest launch for moved owner %s", async slug => {
    const owner = { name: `Owner ${slug}`, slug, path: `/files/apps/tools/my-${slug}/index.html` };
    const saved = { path: owner.path.replace(/^\/files\//, ""), x: 321, y: 147 };
    let document = createDefaultOsViewDocument();
    document = { ...document, desktop: { ...document.desktop, icons: [saved] } };
    let revision = 1;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/settings/onboarding-status")) return await jsonResponse({ complete: true });
      if (url.includes("/api/apps")) return await jsonResponse([owner]);
      if (url.includes("/api/shell/bootstrap")) return await jsonResponse({ layout: { windows: [] }, apps: [owner], modules: [] });
      if (url.includes("/api/os-view-state")) {
        if (init?.method === "PATCH") {
          const mutation = JSON.parse(String(init.body)) as PatchOsViewStateRequest;
          document = mergeOsViewStatePatch(document, mutation.patch); revision += 1;
        }
        return await jsonResponse({ revision, document, updatedAt: "2026-10-10T00:00:00.000Z" });
      }
      return await jsonResponse({});
    }));
    resetShellMode("desktop", true);
    desktopConfigStore.setState({ desktopIcons: [saved] });
    renderDesktop();
    const icon = await screen.findByRole("button", { name: owner.name });
    fireEvent.doubleClick(icon);
    await waitFor(() => expect(windowManagerStore.getState().windows.filter(win => win.path === `matrix-app:${slug}`)).toHaveLength(1));
    expect(windowManagerStore.getState().windows.find(win => win.path === `matrix-app:${slug}`)?.title).toBe(owner.name);
    expect(desktopConfigStore.getState().desktopIcons).toEqual([saved]);
    expect(document.desktop.icons).toEqual([saved]);
  });

  it("registers apps from the scoped shell bootstrap snapshot before network bootstrap returns", async () => {
    const scope = createShellSnapshotScope({ userId: "user_123", pathname: "/" });
    expect(scope).not.toBeNull();
    saveShellSnapshot(scope, {
      bootstrap: {
        layout: { windows: [] },
        modules: [],
        apps: [{ name: "Cached Notes", path: "/files/apps/notes/index.html", icon: "notes", slug: "notes" }],
        icons: { notes: { url: "/icons/notes.png", etag: "\"abc\"", versionedUrl: "/icons/notes.png?v=abc" } },
      },
    });
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/settings/onboarding-status")) return jsonResponse({ complete: true });
      if (url.includes("/api/apps")) return new Promise(() => undefined);
      if (url.includes("/api/shell/bootstrap")) return new Promise(() => undefined);
      return jsonResponse({});
    }));
    resetShellMode("dev", true);

    renderDesktop({ cacheScope: scope });

    await waitFor(() => {
      expect(queryClient.getQueryData(appKeys.list())).toEqual(expect.arrayContaining([
        expect.objectContaining({
          path: "apps/notes/index.html",
          iconUrl: "http://localhost:3000/icons/notes.png?v=abc",
        }),
      ]));
    });
  });

  it("preserves a versioned snapshot icon when the apps query refetches", async () => {
    const scope = createShellSnapshotScope({ userId: "user_123", pathname: "/" });
    expect(scope).not.toBeNull();
    saveShellSnapshot(scope, {
      bootstrap: {
        layout: { windows: [] },
        modules: [],
        apps: [{ name: "Cached Notes", path: "/files/apps/notes/index.html", icon: "notes", slug: "notes" }],
        icons: { notes: { url: "/icons/notes.png", etag: "\"abc\"", versionedUrl: "/icons/notes.png?v=abc" } },
      },
    });
    const appsResponse = deferredResponse();
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/settings/onboarding-status")) return jsonResponse({ complete: true });
      if (url.includes("/api/apps")) return appsResponse.promise;
      if (url.includes("/api/shell/bootstrap")) return new Promise(() => undefined);
      return jsonResponse({});
    }));
    resetShellMode("dev", true);

    renderDesktop({ cacheScope: scope });

    await waitFor(() => {
      expect(queryClient.getQueryData<ApiAppEntry[]>(appKeys.list())).toEqual([
        expect.objectContaining({
          name: "Cached Notes",
          iconUrl: "http://localhost:3000/icons/notes.png?v=abc",
        }),
      ]);
    });

    await act(async () => {
      appsResponse.resolve(new Response(JSON.stringify([{
        name: "Fresh Notes",
        path: "/files/apps/notes/index.html",
        icon: "notes",
        slug: "notes",
      }]), { status: 200, headers: { "Content-Type": "application/json" } }));
      await appsResponse.promise;
    });

    await waitFor(() => {
      expect(queryClient.getQueryData<ApiAppEntry[]>(appKeys.list())).toEqual([
        expect.objectContaining({
          name: "Fresh Notes",
          iconUrl: "http://localhost:3000/icons/notes.png?v=abc",
        }),
      ]);
    });
  });

  it("replaces cached apps with the fresh apps query result", async () => {
    const scope = createShellSnapshotScope({ userId: "user_123", pathname: "/" });
    expect(scope).not.toBeNull();
    saveShellSnapshot(scope, {
      bootstrap: {
        layout: { windows: [] },
        modules: [],
        apps: [{
          name: "Minesweeper",
          path: "/files/apps/winxp-minesweeper/index.html",
          icon: "winxp-minesweeper",
          slug: "winxp-minesweeper",
        }],
      },
    });
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/settings/onboarding-status")) return jsonResponse({ complete: true });
      if (url.includes("/api/apps")) return jsonResponse([{
        name: "Stickies", path: "/files/apps/stickies/dist/index.html", icon: "stickies", slug: "stickies",
      }]);
      if (url.includes("/api/shell/bootstrap")) {
        return jsonResponse({
          layout: { windows: [] },
          modules: [],
          apps: [{
            name: "Stickies",
            path: "/files/apps/stickies/dist/index.html",
            icon: "stickies",
            slug: "stickies",
          }],
        });
      }
      return jsonResponse({});
    }));
    resetShellMode("dev", true);

    renderDesktop({ cacheScope: scope });

    await waitFor(() => {
      const paths = (queryClient.getQueryData<ApiAppEntry[]>(appKeys.list()) ?? []).map((app) => app.path);
      expect(paths).toContain("apps/stickies/index.html");
      expect(paths).not.toContain("apps/winxp-minesweeper/index.html");
    });
  });

});
