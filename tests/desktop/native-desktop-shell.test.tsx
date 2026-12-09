// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NativeDesktopShell from "@desktop/renderer/src/features/desktop-shell/NativeDesktopShell";
import NavigationHeader from "@desktop/renderer/src/features/mission-control/NavigationHeader";
import { DESKTOP_Z_INDEX, NATIVE_DESKTOP_LAYOUT } from "@desktop/renderer/src/design/layering";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useDesktopSurfaces } from "@desktop/renderer/src/stores/desktop-surfaces";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { useUi } from "@desktop/renderer/src/stores/ui";
import { useNativeDesktopMode } from "@desktop/renderer/src/stores/native-desktop-mode";
import { useDesktopAppDrawer } from "@desktop/renderer/src/stores/desktop-app-drawer";
import { useRuntimeComputers } from "@desktop/renderer/src/stores/runtime-computers";
import {
  resetDesktopIconsRuntime,
  useDesktopIcons,
} from "@desktop/renderer/src/stores/desktop-icons";
import { desktopQueryClient } from "@desktop/renderer/src/lib/query-client";
import { seedDesktopApps } from "./apps-query-test-utils";
import { createDefaultOsViewDocument } from "@matrix-os/contracts";
import { DESKTOP_ANALYTICS_EVENT } from "@desktop/renderer/src/lib/desktop-analytics";

// The real client binds runtime- and session-scoped copies (Desktop extras use both).
const boundCopies = {
  forRuntime(this: unknown) { return this; },
  forSession(this: unknown) { return this; },
};

const createObjectURLDescriptor = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const revokeObjectURLDescriptor = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

function mockLoadedWallpaperImage(): void {
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    queueMicrotask(() => callback(0));
    return 0;
  });
  vi.stubGlobal("Image", class {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;

    set src(_value: string) {
      queueMicrotask(() => this.onload?.());
    }
  });
}

async function selectDesktopViewAction(name: "Show desktop" | "Desktop view" | "Canvas view"): Promise<void> {
  fireEvent.pointerDown(screen.getByRole("tab", { name: "Desktop" }), { button: 0, ctrlKey: false });
  const item = await screen.findByRole(name === "Show desktop" ? "menuitem" : "menuitemradio", { name });
  fireEvent.click(item);
}

function getWindowControl(title: string, action: "Close" | "Minimize" | "Maximize"): HTMLElement {
  return within(screen.getByRole("dialog", { name: `${title} window` }))
    .getByRole("button", { name: action });
}

vi.mock("@desktop/renderer/src/features/mission-control/TabContent", async () => {
  const ReactModule = await import("react");
  const { useWindowChrome } = await import("@matrix-os/ui/desktop");
  // Like the real Files explorer (Figma 36.1): it claims the window's controls and draws them.
  function ClaimingFiles({ title }: { title: string }) {
    const chrome = useWindowChrome();
    const claim = chrome?.claim;
    ReactModule.useLayoutEffect(() => claim?.(), [claim]);
    return <div data-testid="files-own-chrome">{chrome?.controls}{title} content</div>;
  }
  return {
    TabPane: ({
      tab,
      layoutRevision,
      settingsSection,
      visualScale,
    }: {
      tab: { title: string; kind?: string };
      layoutRevision?: string;
      settingsSection?: string;
      visualScale?: number;
    }) => (
      <div
        data-layout-revision={layoutRevision}
        data-settings-section={settingsSection}
        data-visual-scale={visualScale}
      >
        {tab.kind === "files" ? <ClaimingFiles title={tab.title} /> : <>{tab.title} content</>}
      </div>
    ),
    TabErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
  };
});
vi.mock("@desktop/renderer/src/features/runtime/RuntimeComputerMenu", () => ({
  default: () => <div>Computer</div>,
}));
vi.mock("@desktop/renderer/src/features/mission-control/AccountMenu", () => ({
  default: () => <div>Account</div>,
}));
vi.mock("@desktop/renderer/src/features/updates/DesktopUpdateButton", () => ({
  default: () => null,
}));
// Studio flags come from the SDK adapter (`system.describe`); its transport has its own tests.
const studioFlags = vi.hoisted(() => ({ on: new Set<string>(), read: null as unknown as ReturnType<typeof vi.fn> }));
vi.mock("@desktop/renderer/src/lib/matrix-client", async (importOriginal) => {
  studioFlags.read = vi.fn((flag: string) => studioFlags.on.has(flag));
  return { ...(await importOriginal<object>()), useDesktopStudioFlag: (flag: string) => studioFlags.read(flag) };
});
vi.mock("@desktop/renderer/src/features/onboarding/GettingStartedPopover", () => ({
  default: () => null,
}));

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  useTabs.setState(useTabs.getInitialState(), true);
  useDesktopSurfaces.setState(useDesktopSurfaces.getInitialState(), true);
  useConnection.setState(useConnection.getInitialState(), true);
  useUi.setState(useUi.getInitialState(), true);
  useNativeDesktopMode.setState(useNativeDesktopMode.getInitialState(), true);
  useDesktopAppDrawer.setState(useDesktopAppDrawer.getInitialState(), true);
  useRuntimeComputers.setState(useRuntimeComputers.getInitialState(), true);
  studioFlags.on.clear();
  resetDesktopIconsRuntime();
  useDesktopIcons.setState(useDesktopIcons.getInitialState(), true);
  desktopQueryClient.clear();
  useNativeDesktopMode.setState({ hydrated: true });
  window.operator = {
    invoke: vi.fn(async (channel: string) => channel === "state:get"
      ? { value: { mode: "desktop" } }
      : { ok: true }),
    on: vi.fn(() => () => undefined),
  };
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (createObjectURLDescriptor) Object.defineProperty(URL, "createObjectURL", createObjectURLDescriptor);
  else Reflect.deleteProperty(URL, "createObjectURL");
  if (revokeObjectURLDescriptor) Object.defineProperty(URL, "revokeObjectURL", revokeObjectURLDescriptor);
  else Reflect.deleteProperty(URL, "revokeObjectURL");
});

describe("native desktop shell", () => {
  it("holds mode-specific chrome until persisted desktop mode is hydrated", () => {
    useNativeDesktopMode.setState({ hydrated: false, mode: "desktop" });

    render(<NativeDesktopShell overlayOpen={false} />);

    expect(screen.getByTestId("desktop-background")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Browser" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open apps" })).toBeNull();
  });

  it("uses a dedicated shell-background layer and presents the first-class Desktop apps", () => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);

    const browserIcon = screen.getByRole("button", { name: "Browser" });
    expect(browserIcon).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Home" })).toBeNull();
    const browserLabel = browserIcon.querySelector<HTMLElement>("[data-desktop-icon-label]");
    expect(browserLabel?.style.color).toBe("rgb(255, 255, 255)");
    expect(browserLabel?.style.background).toBe("");
    expect(browserLabel?.style.textShadow).toContain("rgba(0, 0, 0");
    // Copy pass (visual-copy-desktop.md #2): long names wrap to two lines instead of "Connect A…",
    // and the full name shows on hover.
    const connectApps = screen.getByRole("button", { name: "Connect Apps" });
    const connectLabel = connectApps.querySelector<HTMLElement>("[data-desktop-icon-label]")!;
    expect(connectLabel.className).toContain("line-clamp-2");
    expect(connectLabel.className).not.toContain("truncate");
    expect(connectApps.getAttribute("title")).toBe("Connect Apps");
    for (const name of ["Browser", "Chat", "Terminal", "Files", "Settings", "VS Code"]) {
      const button = screen.getByRole("button", { name });
      expect(button.querySelector("img")?.className).toContain("object-contain");
      expect(button.querySelector("[data-desktop-app-icon]")).toBeNull();
      expect(button.querySelector("[data-desktop-app-icon-shine]")).toBeNull();
    }
    expect(screen.queryByRole("button", { name: "Projects" })).toBeNull();
    expect(screen.getByRole("button", { name: "Connect Apps" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Notes" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Whiteboard" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Editor" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "VS Code" })).toBeTruthy();
    const filesDockIcon = screen.getByTestId("desktop-taskbar-files")
      .querySelector<HTMLElement>("[data-desktop-app-icon]");
    expect(filesDockIcon?.classList.contains("absolute")).toBe(true);
    expect(filesDockIcon?.classList.contains("relative")).toBe(false);
    const filesDockButton = screen.getByTestId("desktop-taskbar-files");
    expect(filesDockButton.classList.contains("bg-[var(--bg-surface)]")).toBe(false);
    expect(filesDockButton.classList.contains("border")).toBe(false);
    const background = screen.getByTestId("desktop-background");
    expect(background.style.background).toContain("--bg-app");
    expect(background.style.zIndex).toBe(String(DESKTOP_Z_INDEX.nativeDesktopBackground));
  });

  it("switches between Desktop and Canvas from visible header controls and keeps Settings reachable", async () => {
    render(<><NavigationHeader /><NativeDesktopShell overlayOpen={false} /></>);

    expect(screen.getByRole("tab", { name: "Desktop" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.doubleClick(screen.getByRole("button", { name: "Settings" }));
    const settingsTab = useTabs.getState().tabs.find((candidate) => candidate.kind === "settings");
    expect(settingsTab).toBeTruthy();
    const settingsContent = await screen.findByText("Settings content");
    fireEvent.click(screen.getByRole("button", { name: "Agents & providers" }));
    expect(settingsContent.getAttribute("data-settings-section")).toBe("agents-providers");
    const desktopBounds = useDesktopSurfaces.getState().surfaces[settingsTab!.id]!.bounds;

    await selectDesktopViewAction("Canvas view");

    expect(useNativeDesktopMode.getState().mode).toBe("canvas");
    expect(screen.getByRole("tab", { name: "Desktop" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("native-desktop-canvas")).toBeTruthy();
    expect(settingsContent.getAttribute("data-settings-section")).toBe("agents-providers");
    expect(useDesktopSurfaces.getState().surfaces[settingsTab!.id]?.mode).toBe("window");
    act(() => useDesktopSurfaces.getState().setSurfaceBounds(
      settingsTab!.id,
      { x: 2_000, y: -600, width: 900, height: 700 },
      { width: 1_200, height: 720 },
      false,
    ));
    const canvasBounds = useDesktopSurfaces.getState().surfaces[settingsTab!.id]!.bounds;

    await selectDesktopViewAction("Desktop view");
    expect(useNativeDesktopMode.getState().mode).toBe("desktop");
    expect(screen.getByRole("tab", { name: "Desktop" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("native-desktop-workspace")).toBeTruthy();
    expect(useDesktopSurfaces.getState().surfaces[settingsTab!.id]!.bounds).toEqual(desktopBounds);

    await selectDesktopViewAction("Canvas view");
    expect(useDesktopSurfaces.getState().surfaces[settingsTab!.id]!.bounds).toEqual(canvasBounds);
  });

  it("opens the background menu from an empty desktop right-click", async () => {
    render(<NativeDesktopShell overlayOpen={false} />);

    const iconLayer = screen.getByRole("navigation", { name: "Desktop apps" });
    expect(iconLayer.className).toContain("pointer-events-none");
    expect(screen.getByRole("button", { name: "Chat" }).className).toContain("pointer-events-auto");
    fireEvent.contextMenu(screen.getByTestId("native-desktop-workspace"));

    expect(await screen.findByText("Change background…")).toBeTruthy();
  });

  it("toggles show desktop when the empty desktop surface is clicked", () => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Terminal" }));

    const terminalTab = useTabs.getState().tabs.find((candidate) => candidate.kind === "terminals");
    expect(terminalTab).toBeTruthy();
    fireEvent.click(screen.getByTestId("native-desktop-workspace"));
    expect(useDesktopSurfaces.getState().desktopHiddenSurfaceIds).toContain(terminalTab!.id);

    fireEvent.click(screen.getByTestId("native-desktop-workspace"));
    expect(useDesktopSurfaces.getState().surfaces[terminalTab!.id]?.mode).toBe("window");
  });

  it("loads the configured wallpaper through the authenticated API and revokes it on runtime change", async () => {
    mockLoadedWallpaperImage();
    const createObjectURL = vi.fn(() => "blob:desktop-wallpaper");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    const firstApi = {
      get: vi.fn(async () => ({ background: { type: "wallpaper", name: "moraine-lake.jpg" } })),
      getBlob: vi.fn(async () => new Blob(["wallpaper"], { type: "image/jpeg" })),
      ...boundCopies,
    };
    useConnection.setState({ api: firstApi as never });
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);

    await waitFor(() => {
      expect(screen.getByTestId("desktop-background").style.backgroundImage)
        .toBe('url("blob:desktop-wallpaper")');
    });
    expect(firstApi.get).toHaveBeenCalledWith("/api/settings/desktop");
    expect(firstApi.getBlob).toHaveBeenCalledWith(
      `/api/files/blob?path=${encodeURIComponent("system/wallpapers/moraine-lake.jpg")}`,
      { maxBytes: 10 * 1024 * 1024 },
    );

    act(() => {
      useConnection.setState({
        api: {
          get: vi.fn(async () => ({ background: { type: "solid", color: "#123456" } })),
          ...boundCopies,
        } as never,
      });
    });
    await waitFor(() => expect(screen.getByTestId("desktop-background").style.backgroundColor).toBe("rgb(18, 52, 86)"));
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:desktop-wallpaper");
  });

  it("refreshes the wallpaper when the desktop regains focus", async () => {
    mockLoadedWallpaperImage();
    const createObjectURL = vi.fn(() => "blob:first-wallpaper");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    const backgrounds = [
      { background: { type: "wallpaper", name: "moraine-lake.jpg" } },
      { background: { type: "solid", color: "#123456" } },
    ];
    const api = {
      get: vi.fn(async (path: string) => {
        if (path === "/api/apps") return { apps: [] };
        if (path === "/api/os-view-state") {
          return { revision: 1, document: createDefaultOsViewDocument(), updatedAt: "2026-08-30T12:00:00.000Z" };
        }
        return path === "/api/settings/desktop" ? backgrounds.shift() : {};
      }),
      getBlob: vi.fn(async () => new Blob(["wallpaper"], { type: "image/jpeg" })),
      ...boundCopies,
    };
    useConnection.setState({ api: api as never });
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);
    await waitFor(() => {
      expect(screen.getByTestId("desktop-background").style.backgroundImage)
        .toBe('url("blob:first-wallpaper")');
    });

    fireEvent.focus(window);

    await waitFor(() => {
      expect(screen.getByTestId("desktop-background").style.backgroundColor).toBe("rgb(18, 52, 86)");
    });
    expect(api.get.mock.calls.filter(([path]) => path === "/api/settings/desktop")).toHaveLength(2);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:first-wallpaper");
  });

  it("refreshes the background after returning from the hosted Browser to Desktop", async () => {
    const backgrounds = [
      { background: { type: "solid", color: "#111111" } },
      { background: { type: "solid", color: "#223344" } },
    ];
    const api = {
      get: vi.fn(async (path: string) => {
        if (path === "/api/apps") return { apps: [] };
        if (path === "/api/os-view-state") {
          return { revision: 1, document: createDefaultOsViewDocument(), updatedAt: "2026-08-30T12:00:00.000Z" };
        }
        return path === "/api/settings/desktop" ? backgrounds.shift() : {};
      }),
      ...boundCopies,
    };
    useConnection.setState({ api: api as never });
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);
    await waitFor(() => {
      expect(screen.getByTestId("desktop-background").style.backgroundColor).toBe("rgb(17, 17, 17)");
    });

    fireEvent.doubleClick(screen.getByRole("button", { name: "Browser" }));
    fireEvent.click(getWindowControl("Browser", "Maximize"));
    await selectDesktopViewAction("Show desktop");

    await waitFor(() => {
      expect(screen.getByTestId("desktop-background").style.backgroundColor).toBe("rgb(34, 51, 68)");
    });
    expect(api.get.mock.calls.filter(([path]) => path === "/api/settings/desktop")).toHaveLength(2);
  });

  it.each([
    ["closing", () => fireEvent.click(screen.getByRole("button", { name: "Close Browser" }))],
    ["restoring", () => fireEvent.doubleClick(screen.getByRole("tab", { name: "Browser" }))],
  ])("refreshes the background after %s the maximized Browser", (_action, leaveBrowser) => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Browser" }));
    fireEvent.click(getWindowControl("Browser", "Maximize"));
    const before = useUi.getState().desktopBackgroundRefreshRequest;

    leaveBrowser();

    expect(useUi.getState().desktopBackgroundRefreshRequest).toBe(before + 1);
  });

  it("opens desktop destinations as floating windows", () => {
    render(<NativeDesktopShell overlayOpen={false} />);

    fireEvent.doubleClick(screen.getByRole("button", { name: "Chat" }));

    expect(screen.getByRole("dialog", { name: "Chat window" })).toBeTruthy();
    expect(screen.getByText("Chat content")).toBeTruthy();
    expect(document.querySelector("[data-os-window-chrome-placement]")?.textContent).toBe("");
    expect(useDesktopSurfaces.getState().surfaces[useTabs.getState().activeTabId!]?.mode).toBe("window");
  });

  it("deep-links Connect Apps to its Settings section and launches native Notes plus bundled Whiteboard", () => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);

    fireEvent.doubleClick(screen.getByRole("button", { name: "Connect Apps" }));
    expect(useTabs.getState().tabs.find((tab) => tab.kind === "settings")?.title).toBe("Connect Apps");
    expect(screen.getByText("Connect Apps content").getAttribute("data-settings-section")).toBe("services");

    fireEvent.doubleClick(screen.getByRole("button", { name: "Settings" }));
    expect(useTabs.getState().tabs.find((tab) => tab.kind === "settings")?.title).toBe("Settings");
    expect(screen.getByText("Settings content").getAttribute("data-settings-section")).toBe("agents-providers");

    fireEvent.doubleClick(screen.getByRole("button", { name: "Notes" }));
    fireEvent.doubleClick(screen.getByRole("button", { name: "Whiteboard" }));

    expect(useTabs.getState().tabs).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "notes", title: "Notes" }),
      expect.objectContaining({ kind: "app", slug: "whiteboard", title: "Whiteboard" }),
    ]));
  });

  it("launches the Monaco Editor and hosted VS Code as first-class windows", () => {
    render(<NativeDesktopShell overlayOpen={false} />);

    fireEvent.doubleClick(screen.getByRole("button", { name: "Editor" }));
    fireEvent.doubleClick(screen.getByRole("button", { name: "VS Code" }));

    expect(useTabs.getState().tabs).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "editor", title: "Editor" }),
      expect.objectContaining({ kind: "vscode", title: "VS Code" }),
    ]));
    expect(screen.getByRole("dialog", { name: "VS Code window" })).toBeTruthy();
  });

  it("normalizes restored legacy Chat, Projects, and Project tabs into one Work surface", () => {
    useTabs.setState({
      tabs: [
        { id: "chat", kind: "chat", title: "Chat", closable: false },
        { id: "projects", kind: "projects", title: "Projects", closable: false },
        {
          id: "project",
          kind: "project",
          projectSlug: "matrix-os",
          chatId: "chat-42",
          title: "Matrix OS",
          closable: false,
        },
      ],
      activeTabId: "project",
    });

    render(<NativeDesktopShell overlayOpen={false} />);

    expect(useTabs.getState().tabs).toEqual([
      expect.objectContaining({
        id: "project",
        kind: "work",
        title: "Chat",
        workRoute: "project",
        projectSlug: "matrix-os",
        chatId: "chat-42",
      }),
    ]);
  });

  it("offers Settings as a native app and maximizes it into tabs", async () => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);

    const settingsIcon = screen.getByRole("button", { name: "Settings" });
    fireEvent.doubleClick(settingsIcon);

    const settingsTab = useTabs.getState().tabs.find((candidate) => candidate.kind === "settings");
    expect(settingsTab).toBeTruthy();
    expect(useDesktopSurfaces.getState().surfaces[settingsTab!.id]?.mode).toBe("window");
    expect(screen.getByRole("dialog", { name: "Settings window" })).toBeTruthy();
    const settingsWindow = screen.getByRole("dialog", { name: "Settings window" });
    expect(settingsWindow.querySelector("[data-os-window-sidebar]")).toBeTruthy();
    expect(settingsWindow.querySelector('[data-os-window-chrome-placement="sidebar"]')?.textContent).not.toContain("Settings");
    expect(within(settingsWindow).getByRole("navigation", { name: "Settings sections" })).toBeTruthy();
    expect(within(settingsWindow).queryByRole("heading", { name: "Settings" })).toBeNull();
    expect(within(settingsWindow).getByRole("button", { name: "Account" })).toBeTruthy();
    expect(within(settingsWindow).getByRole("button", { name: "Organization" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Settings" })).toBeNull();

    fireEvent.click(getWindowControl("Settings", "Maximize"));

    expect(useDesktopSurfaces.getState().surfaces[settingsTab!.id]?.mode).toBe("tab");
    expect(screen.getByRole("tab", { name: "Settings" }).getAttribute("aria-selected")).toBe("true");

    await selectDesktopViewAction("Show desktop");
    expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
  });

  it("opens Terminal as its own window and only adds it to the main tab strip when maximized", async () => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);

    fireEvent.doubleClick(screen.getByRole("button", { name: "Terminal" }));

    const terminalTab = useTabs.getState().tabs.find((candidate) => candidate.kind === "terminals");
    expect(terminalTab).toBeTruthy();
    expect(useDesktopSurfaces.getState().surfaces[terminalTab!.id]?.mode).toBe("window");
    expect(screen.getByRole("dialog", { name: "Terminal window" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Desktop" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();

    fireEvent.click(getWindowControl("Terminal", "Maximize"));

    expect(useDesktopSurfaces.getState().surfaces[terminalTab!.id]?.mode).toBe("tab");
    expect(screen.getByRole("tab", { name: "Terminal" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("navigation", { name: "Running apps" })).toBeNull();

    await selectDesktopViewAction("Show desktop");
    expect(screen.getByRole("tab", { name: "Desktop" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "Browser" })).toBeTruthy();
    expect(useDesktopSurfaces.getState().desktopHiddenSurfaceIds).toEqual([]);

    await selectDesktopViewAction("Show desktop");
    expect(useDesktopSurfaces.getState().desktopHiddenSurfaceIds).not.toContain(terminalTab!.id);
    expect(useDesktopSurfaces.getState().surfaces[terminalTab!.id]?.mode).toBe("tab");

    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));

    fireEvent.click(screen.getByRole("button", { name: "Close Terminal" }));

    expect(useDesktopSurfaces.getState().surfaces[terminalTab!.id]?.mode).toBe("closed");
    expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
    expect(document.querySelector("[data-native-desktop-shell]")).toBeTruthy();
  });

  it("forwards native Canvas zoom to terminal surfaces without replacing the surface", () => {
    useNativeDesktopMode.setState({ mode: "canvas", hydrated: true, zoom: 0.5 });
    render(<NativeDesktopShell overlayOpen={false} />);

    fireEvent.doubleClick(screen.getByRole("button", { name: "Terminal" }));
    const terminalContent = screen.getByText("Terminal content");
    expect(terminalContent.getAttribute("data-visual-scale")).toBe("0.5");

    act(() => useNativeDesktopMode.setState({ zoom: 2 }));

    expect(screen.getByText("Terminal content")).toBe(terminalContent);
    expect(terminalContent.getAttribute("data-visual-scale")).toBe("2");
  });

  it("puts restore and close controls inside each maximized tab", () => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Terminal" }));
    fireEvent.click(getWindowControl("Terminal", "Maximize"));

    expect(screen.getByRole("button", { name: "Restore Terminal as window" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close Terminal" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Minimize Terminal tab" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Restore Terminal as window" }));
    expect(useDesktopSurfaces.getState().surfaces[useTabs.getState().activeTabId!]?.mode)
      .toBe("window");
    expect(screen.getByRole("tab", { name: "Desktop" }).getAttribute("aria-selected")).toBe("true");
  });

  it("opens Chat as a floating window and only adds it to the tab strip when maximized", () => {
    const events: unknown[] = [];
    const capture = (event: Event) => events.push((event as CustomEvent).detail);
    window.addEventListener(DESKTOP_ANALYTICS_EVENT, capture);
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);

    fireEvent.doubleClick(screen.getByRole("button", { name: "Chat" }));

    expect(events).toContainEqual({ name: "desktop_app_opened", appKind: "chat" });
    window.removeEventListener(DESKTOP_ANALYTICS_EVENT, capture);

    const tab = useTabs.getState().tabs.find((candidate) => candidate.kind === "work");
    expect(tab).toBeTruthy();
    expect(useDesktopSurfaces.getState().surfaces[tab!.id]?.mode).toBe("window");
    expect(screen.getByRole("dialog", { name: "Chat window" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Desktop" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("tab", { name: "Chat" })).toBeNull();

    fireEvent.click(getWindowControl("Chat", "Maximize"));

    expect(useDesktopSurfaces.getState().surfaces[tab!.id]?.mode).toBe("tab");
    expect(screen.getByRole("tab", { name: "Chat" }).getAttribute("aria-selected")).toBe("true");
  });

  it("keeps Browser launch, focus, minimize and close in the browser analytics category", () => {
    const events: unknown[] = [];
    const capture = (event: Event) => events.push((event as CustomEvent).detail);
    window.addEventListener(DESKTOP_ANALYTICS_EVENT, capture);
    try {
      render(<NativeDesktopShell overlayOpen={false} />);
      fireEvent.doubleClick(screen.getByRole("button", { name: "Browser" }));
      fireEvent.click(screen.getByRole("button", { name: "Focus Browser" }));
      fireEvent.click(getWindowControl("Browser", "Minimize"));
      fireEvent.click(screen.getByRole("button", { name: "Restore Browser" }));
      fireEvent.click(getWindowControl("Browser", "Close"));
      for (const name of ["desktop_app_opened", "desktop_app_focused", "desktop_app_minimized", "desktop_app_closed"]) {
        expect(events).toContainEqual({ name, appKind: "browser" });
      }
      expect(events).not.toContainEqual(expect.objectContaining({ appKind: "installed_app" }));
    } finally {
      window.removeEventListener(DESKTOP_ANALYTICS_EVENT, capture);
    }
  });

  it("tracks Create app and user-installed app launches without app identity", () => {
    const events: unknown[] = [];
    const capture = (event: Event) => events.push((event as CustomEvent).detail);
    window.addEventListener(DESKTOP_ANALYTICS_EVENT, capture);
    seedDesktopApps([{ slug: "customer-roadmap", name: "Customer Roadmap" }]);
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);

    fireEvent.click(screen.getAllByRole("button", { name: "Open App Launcher" }).at(-1)!);
    fireEvent.click(within(screen.getByRole("dialog", { name: "App launcher" }))
      .getByRole("button", { name: "Customer Roadmap" }));
    expect(events).toContainEqual({ name: "desktop_app_opened", appKind: "installed_app" });

    fireEvent.click(screen.getAllByRole("button", { name: "Open App Launcher" }).at(-1)!);
    fireEvent.click(within(screen.getByRole("dialog", { name: "App launcher" }))
      .getByRole("button", { name: "Create app" }));
    expect(events).toContainEqual({ name: "desktop_app_creation_started" });
    expect(JSON.stringify(events)).not.toContain("customer-roadmap");
    expect(JSON.stringify(events)).not.toContain("Customer Roadmap");
    window.removeEventListener(DESKTOP_ANALYTICS_EVENT, capture);
  });

  it("opens Apps as a transient launcher instead of a desktop app surface", () => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);

    expect(screen.queryByRole("button", { name: "Apps" })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Open App Launcher" }).at(-1)!);

    const launcher = screen.getByRole("dialog", { name: "App launcher" });
    expect(launcher.className).toContain("h-full");
    expect(launcher.className).toContain("w-full");
    expect(launcher.className).toContain("max-h-none");
    expect(launcher.className).toContain("max-w-none");
    expect(launcher.className).toContain("m-0");
    expect(launcher.className).toContain("border-0");
    expect(launcher.className).toContain("p-0");
    expect(useTabs.getState().tabs.some((tab) => tab.kind === "apps")).toBe(false);
    expect(screen.queryByRole("dialog", { name: "Apps window" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Close App Launcher" }));
    expect(screen.queryByRole("dialog", { name: "App launcher" })).toBeNull();

    fireEvent.click(screen.getAllByRole("button", { name: "Open App Launcher" }).at(-1)!);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "App launcher" })).toBeNull();
  });

  it("keeps cached apps visible while refreshing the catalog when the launcher opens", async () => {
    let resolveApps!: (value: unknown) => void;
    const appsResponse = new Promise<unknown>((resolve) => {
      resolveApps = resolve;
    });
    const api = {
      get: vi.fn((path: string) => path === "/api/apps"
        ? appsResponse
        : Promise.resolve({ background: { type: "solid", color: "#111111" } })),
      // The real client binds runtime-scoped calls (the launcher's seen-apps file).
      ...boundCopies,
    };
    useConnection.setState({
      api: api as never,
      platformHost: "https://runtime.example.com",
      authGeneration: 1,
      runtimeSlot: "primary",
    });
    seedDesktopApps([{ slug: "cached", name: "Cached App" }]);
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);

    fireEvent.click(screen.getAllByRole("button", { name: "Open App Launcher" }).at(-1)!);

    expect(within(screen.getByRole("dialog", { name: "App launcher" }))
      .getByRole("button", { name: "Cached App" })).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith("/api/apps", expect.objectContaining({ signal: expect.any(AbortSignal) }));

    await act(async () => {
      resolveApps({ apps: [{ slug: "fresh", name: "Fresh App" }] });
      await appsResponse;
    });

    await waitFor(() => {
      const launcher = within(screen.getByRole("dialog", { name: "App launcher" }));
      expect(launcher.getByRole("button", { name: "Fresh App" })).toBeTruthy();
      expect(launcher.queryByRole("button", { name: "Cached App" })).toBeNull();
    });
  });

  it("adds an existing generated app from the launcher and renders its persisted Desktop icon", async () => {
    const sushi = {
      slug: "sushi-counter",
      name: "Sushi Counter",
      path: "apps/sushi-counter/index.html",
      appIdentity: "sushi-counter",
    };
    const api = {
      get: vi.fn((path: string) => path === "/api/apps"
        ? Promise.resolve({ apps: [sushi] })
        : Promise.resolve({ background: { type: "solid", color: "#111111" } })),
      patch: vi.fn(async () => ({ ok: true })),
      ...boundCopies,
    };
    useConnection.setState({
      api: api as never,
      platformHost: "https://runtime.example.com",
      authGeneration: 1,
      runtimeSlot: "primary",
    });
    useDesktopIcons.setState({ icons: createDefaultOsViewDocument().desktop.icons, loaded: true });
    seedDesktopApps([sushi]);
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);

    fireEvent.click(screen.getAllByRole("button", { name: "Open App Launcher" }).at(-1)!);
    const launcher = within(screen.getByRole("dialog", { name: "App launcher" }));
    fireEvent.contextMenu(launcher.getByRole("button", { name: "Sushi Counter" }));
    fireEvent.click(launcher.getByRole("menuitem", { name: "Add Sushi Counter to Desktop" }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "App launcher" })).toBeNull());
    expect(screen.getByRole("button", { name: "Sushi Counter" })).toBeTruthy();
    expect(api.patch).toHaveBeenCalledWith("/api/os-view-state", expect.objectContaining({
      patch: {
        desktop: {
          icons: expect.arrayContaining([
            expect.objectContaining({ path: "apps/sushi-counter/index.html" }),
          ]),
        },
      },
    }));
  });

  it("switches Electron Desktop to Canvas and back without replacing shared apps or geometry", () => {
    seedDesktopApps([]);
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Chat" }));
    const chatTab = useTabs.getState().tabs.find((tab) => tab.kind === "work")!;
    const desktopBounds = useDesktopSurfaces.getState().surfaces[chatTab.id]!.bounds;

    fireEvent.click(screen.getAllByRole("button", { name: "Open App Launcher" }).at(-1)!);
    fireEvent.click(within(screen.getByRole("dialog", { name: "App launcher" }))
      .getByRole("button", { name: "Canvas" }));

    expect(useNativeDesktopMode.getState().mode).toBe("canvas");
    expect(screen.getByTestId("native-desktop-canvas")).toBeTruthy();
    expect(screen.getByText("Chat content")).toBeTruthy();
    expect(useTabs.getState().tabs.find((tab) => tab.id === chatTab.id)).toEqual(chatTab);

    act(() => useDesktopSurfaces.getState().setSurfaceBounds(
      chatTab.id,
      { x: 2_000, y: -600, width: 900, height: 700 },
      { width: 1_200, height: 720 },
      false,
    ));
    const canvasBounds = useDesktopSurfaces.getState().surfaces[chatTab.id]!.bounds;

    fireEvent.click(screen.getAllByRole("button", { name: "Open App Launcher" }).at(-1)!);
    fireEvent.click(within(screen.getByRole("dialog", { name: "App launcher" }))
      .getByRole("button", { name: "Desktop" }));
    expect(useNativeDesktopMode.getState().mode).toBe("desktop");
    expect(useDesktopSurfaces.getState().surfaces[chatTab.id]!.bounds).toEqual(desktopBounds);

    fireEvent.click(screen.getAllByRole("button", { name: "Open App Launcher" }).at(-1)!);
    fireEvent.click(within(screen.getByRole("dialog", { name: "App launcher" }))
      .getByRole("button", { name: "Canvas" }));
    expect(useDesktopSurfaces.getState().surfaces[chatTab.id]!.bounds).toEqual(canvasBounds);
  });

  it("retains launcher icon elements after closing so reopening does not download them again", () => {
    useConnection.setState({ platformHost: "https://runtime.example.com" });
    seedDesktopApps([{ slug: "notes", name: "Notes" }]);
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);

    fireEvent.click(screen.getAllByRole("button", { name: "Open App Launcher" }).at(-1)!);
    const firstIcon = within(screen.getByRole("dialog", { name: "App launcher" }))
      .getByRole("button", { name: "Notes" }).querySelector("img");
    expect(firstIcon).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close App Launcher" }));
    expect(screen.queryByRole("dialog", { name: "App launcher" })).toBeNull();
    expect(firstIcon?.isConnected).toBe(true);

    fireEvent.click(screen.getAllByRole("button", { name: "Open App Launcher" }).at(-1)!);
    const reopenedIcon = within(screen.getByRole("dialog", { name: "App launcher" }))
      .getByRole("button", { name: "Notes" }).querySelector("img");
    expect(reopenedIcon).toBe(firstIcon);
  });

  it("keeps the fixed header sidebar tab inert beside maximized workspace tabs", () => {
    useConnection.setState({ platformHost: "https://runtime.example.com" });
    seedDesktopApps([{ slug: "notes", name: "Notes" }]);
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Terminal" }));
    fireEvent.click(getWindowControl("Terminal", "Maximize"));

    fireEvent.click(screen.getByRole("tab", { name: "Sidebar" }));

    const terminalTab = useTabs.getState().tabs.find((candidate) => candidate.kind === "terminals")!;
    expect(useDesktopSurfaces.getState().surfaces[terminalTab.id]?.mode).toBe("tab");
    expect(screen.getByRole("tab", { name: "Terminal" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "App launcher" })).toBeNull();
    expect(useTabs.getState().tabs.some((tab) => tab.kind === "app")).toBe(false);
  });

  it("opens the all-open-apps drawer from Sidebar and dismisses it by close, Escape, and backdrop", async () => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);

    expect(screen.getByTestId("desktop-app-drawer-layer").hasAttribute("inert")).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: "Sidebar" }));
    expect(screen.getByRole("dialog", { name: "All open apps" })).toBeTruthy();
    expect(screen.getByTestId("desktop-app-drawer-layer").hasAttribute("inert")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Close all open apps" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "All open apps" })).toBeNull());
    expect(screen.getByTestId("desktop-app-drawer-layer").hasAttribute("inert")).toBe(true);

    fireEvent.click(screen.getByRole("tab", { name: "Sidebar" }));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "All open apps" })).toBeNull());

    fireEvent.click(screen.getByRole("tab", { name: "Sidebar" }));
    fireEvent.pointerDown(screen.getByTestId("desktop-app-drawer-backdrop"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "All open apps" })).toBeNull());
  });

  it("does not activate a preview when its close control receives a keyboard event", () => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Settings" }));
    const settingsId = useTabs.getState().activeTabId!;
    fireEvent.click(within(screen.getByRole("dialog", { name: "Settings window" })).getByRole("button", { name: "Minimize" }));
    fireEvent.doubleClick(screen.getByRole("button", { name: "Terminal" }));
    const terminalId = useTabs.getState().activeTabId!;
    fireEvent.click(screen.getByRole("tab", { name: "Sidebar" }));

    const closeSettings = screen.getByRole("button", { name: "Close Settings preview" });
    fireEvent.keyDown(closeSettings, { key: "Enter" });

    expect(useTabs.getState().activeTabId).toBe(terminalId);
    expect(screen.getByRole("dialog", { name: "All open apps" })).toBeTruthy();

    fireEvent.click(closeSettings);
    expect(useTabs.getState().tabs.some((tab) => tab.id === settingsId)).toBe(false);
  });

  it("routes preview tiles to minimized, tabbed, and windowed apps without activating a close action", async () => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Settings" }));
    const settingsId = useTabs.getState().activeTabId!;
    fireEvent.click(within(screen.getByRole("dialog", { name: "Settings window" })).getByRole("button", { name: "Minimize" }));
    fireEvent.doubleClick(screen.getByRole("button", { name: "Terminal" }));
    const terminalId = useTabs.getState().activeTabId!;
    fireEvent.click(within(screen.getByRole("dialog", { name: "Terminal window" })).getByRole("button", { name: "Maximize" }));
    fireEvent.click(screen.getByRole("tab", { name: "Sidebar" }));

    fireEvent.click(screen.getByRole("button", { name: "Preview Settings" }));
    expect(useDesktopSurfaces.getState().surfaces[settingsId]?.mode).toBe("window");
    expect(useTabs.getState().activeTabId).toBe(settingsId);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "All open apps" })).toBeNull());

    fireEvent.click(screen.getByRole("tab", { name: "Sidebar" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview Terminal" }));
    expect(useDesktopSurfaces.getState().surfaces[terminalId]?.mode).toBe("tab");
    expect(useDesktopSurfaces.getState().workspaceView).toBe("tabs");

    fireEvent.click(screen.getByRole("tab", { name: "Sidebar" }));
    fireEvent.click(screen.getByRole("button", { name: "Close Settings preview" }));
    expect(useTabs.getState().tabs.some((tab) => tab.id === settingsId)).toBe(false);
    expect(useTabs.getState().activeTabId).toBe(terminalId);
    expect(screen.getByRole("dialog", { name: "All open apps" })).toBeTruthy();
    const terminalPreviewClose = screen.getByRole("button", { name: "Close Terminal preview" });
    expect(terminalPreviewClose.classList.contains("size-5")).toBe(true);
    expect(terminalPreviewClose.classList.contains("rounded-[4.8px]")).toBe(true);
    expect(terminalPreviewClose.style.border).toContain("var(--border-default");
  });

  it("uses the same icon-and-name tile treatment for first-party and user apps", () => {
    useConnection.setState({ platformHost: "https://runtime.example.com" });
    seedDesktopApps([{ slug: "notes", name: "Notes" }]);
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Terminal" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Open App Launcher" }).at(-1)!);
    fireEvent.click(within(screen.getByRole("dialog", { name: "App launcher" }))
      .getByRole("button", { name: "Notes" }));
    fireEvent.click(screen.getByRole("tab", { name: "Sidebar" }));

    expect(screen.getAllByTestId("desktop-preview-icon-tile").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("button", { name: "Preview Terminal" }).textContent).toContain("Terminal");
    expect(screen.getByRole("button", { name: "Preview Notes" }).textContent).toContain("Notes");
    expect(within(screen.getByRole("button", { name: "Preview Terminal" })).getByLabelText("Terminal")
      .classList.contains("rounded-[24px]")).toBe(true);
  });

  it("opens launcher apps as windows after returning from retained tabs to the Desktop", async () => {
    useConnection.setState({ platformHost: "https://runtime.example.com" });
    seedDesktopApps([{ slug: "notes", name: "Notes" }]);
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Terminal" }));
    fireEvent.click(getWindowControl("Terminal", "Maximize"));
    await selectDesktopViewAction("Show desktop");

    fireEvent.click(screen.getAllByRole("button", { name: "Open App Launcher" })[0]!);
    fireEvent.click(within(screen.getByRole("dialog", { name: "App launcher" }))
      .getByRole("button", { name: "Notes" }));

    const notesTab = useTabs.getState().tabs.find((candidate) => candidate.kind === "notes")!;
    expect(useDesktopSurfaces.getState().workspaceView).toBe("desktop");
    expect(useDesktopSurfaces.getState().surfaces[notesTab.id]?.mode).toBe("window");
  });

  it("dismisses the transient launcher when its empty backdrop is clicked", () => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);
    fireEvent.click(screen.getAllByRole("button", { name: "Open App Launcher" })[0]!);

    fireEvent.pointerDown(screen.getByTestId("app-launcher-backdrop"));

    expect(screen.queryByRole("dialog", { name: "App launcher" })).toBeNull();
  });

  it("minimizes a window to the taskbar and restores it", () => {
    render(<NativeDesktopShell overlayOpen={false} />);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Chat" }));
    const tabId = useTabs.getState().activeTabId!;

    fireEvent.click(getWindowControl("Chat", "Minimize"));
    expect(screen.queryByRole("dialog", { name: "Chat window" })).toBeNull();
    expect(useDesktopSurfaces.getState().surfaces[tabId]?.mode).toBe("minimized");

    fireEvent.click(screen.getByRole("button", { name: "Restore Chat" }));
    expect(screen.getByRole("dialog", { name: "Chat window" })).toBeTruthy();
    expect(useDesktopSurfaces.getState().surfaces[tabId]?.mode).toBe("window");
  });

  it("keeps the running-apps scrollbar hidden inside the taskbar", () => {
    render(<NativeDesktopShell overlayOpen={false} />);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Chat" }));

    const runningApps = screen.getByTestId("desktop-taskbar-running-apps");
    expect(runningApps.className).toContain("[scrollbar-width:none]");
    expect(runningApps.className).toContain("[&::-webkit-scrollbar]:hidden");
    expect(runningApps.className).not.toContain("pb-2");
    const workButton = screen.getByRole("button", { name: "Focus Chat" });
    expect(workButton.className).not.toContain("hover:-translate-y-0.5");
    expect(workButton.querySelector("[data-desktop-app-icon]")?.className)
      .toContain("group-hover:-translate-y-0.5");
    expect(workButton.parentElement?.className).toContain("flex-col");
    expect(workButton.parentElement?.className).toContain("gap-0.5");
    expect(workButton.parentElement?.querySelector("[data-taskbar-running-indicator]"))
      .toBeTruthy();
  });

  it("does not reserve an empty dock slot when no apps are running", () => {
    render(<NativeDesktopShell overlayOpen={false} />);

    const dock = screen.getByRole("navigation", { name: "Running apps" });
    expect(dock.style.borderRadius).toBe("16px");
    expect(dock.style.border).toBe("1px solid rgba(255, 255, 255, 0.15)");
    expect(dock.style.background).toBe("rgba(255, 255, 255, 0.3)");
    expect(dock.style.boxShadow).toContain("rgba(0, 0, 0, 0.05)");
    expect(dock.style.backdropFilter).toBe("blur(67.95704650878906px)");
    expect(dock.style.padding).toBe("6px 6px 0px");
    expect(dock.style.gap).toBe("6px");
    const launcher = dock.querySelector<HTMLElement>("[aria-label='Open App Launcher']");
    expect(launcher?.style.background).toBe("");
    const launcherAppIcon = launcher?.querySelector<HTMLElement>("[data-desktop-app-icon]");
    expect(launcherAppIcon?.style.background).toBe("");
    expect(launcher?.querySelector("img")?.getAttribute("width")).toBe("44");
    expect(launcherAppIcon?.className).toContain("group-hover:-translate-y-0.5");
    expect(launcher?.querySelector("[data-desktop-app-icon-shine]")).toBeNull();
    expect(dock.querySelector("[data-testid='desktop-taskbar-files'] [data-desktop-app-icon-shine]")).toBeNull();
    expect(dock.style.minWidth).toBe("");
    expect(dock.querySelector("[data-testid='desktop-taskbar-running-apps']"))
      .toBeNull();
    expect([...dock.querySelectorAll("span")].filter((element) => element.classList.contains("h-[50px]")
      && element.classList.contains("w-px"))).toHaveLength(0);
  });

  it("shows the Figma 8.3 Studio dock while studio_v2_ws9 is on, and opens a pinned app from it", async () => {
    studioFlags.on.add("studio_v2_ws9");
    const api = {
      get: vi.fn(async (path: string) => (path === "/api/apps" ? { apps: [] } : {})),
      ...boundCopies,
    };
    useConnection.setState({ api: api as never, runtimeSlot: "studio-dock-on", authGeneration: 1 });
    render(<NativeDesktopShell overlayOpen={false} />);

    await waitFor(() => expect(document.querySelector("[data-studio-dock]")).toBeTruthy());
    const dock = screen.getByRole("navigation", { name: "Running apps" });
    expect([...dock.querySelectorAll("button")].map((button) => button.getAttribute("title")))
      .toEqual(["App Launcher", "Chat", "Terminal", "Files", "Browser", "Settings"]);

    fireEvent.click(within(dock).getByRole("button", { name: "Open Terminal" }));
    expect(screen.getByRole("dialog", { name: "Terminal window" })).toBeTruthy();
    expect(within(screen.getByRole("navigation", { name: "Running apps" })).getByRole("button", { name: "Focus Terminal" })
      .parentElement?.querySelector("[data-taskbar-running-indicator]")).toBeTruthy();
  });

  it("gives each window one 36 px Studio identity header while studio_v2_ws9 is on", async () => {
    studioFlags.on.add("studio_v2_ws9");
    const api = { get: vi.fn(async () => ({})), ...boundCopies };
    useConnection.setState({ api: api as never, runtimeSlot: "studio-header", authGeneration: 1 });
    useRuntimeComputers.setState({ computers: [{ runtimeSlot: "studio-header", label: "Build box" }] as never });
    render(<NativeDesktopShell overlayOpen={false} />);
    await waitFor(() => expect(document.querySelector("[data-studio-dock]")).toBeTruthy());

    fireEvent.doubleClick(screen.getByRole("button", { name: "Terminal" }));
    const terminal = screen.getByRole("dialog", { name: "Terminal window" });
    const header = within(terminal).getByRole("toolbar", { name: "Terminal window" });
    expect(header.style.height).toBe("36px");
    expect(within(header).getByText("Build box")).toBeTruthy();
    expect(within(terminal).getAllByRole("button", { name: "Close" })).toHaveLength(1);
    expect(terminal.querySelector("[data-testid='desktop-window-drag-handle']")).toBeNull();

    fireEvent.click(within(header).getByRole("button", { name: "Minimize" }));
    expect(screen.queryByRole("dialog", { name: "Terminal window" })).toBeNull();
  });

  // Figma 36.1 / D-13: Files draws the window's traffic lights in its own tabs row, so the window
  // shows one set of controls and no identity header above it.
  it("lets Files draw the window controls itself, with no second header", async () => {
    studioFlags.on.add("studio_v2_ws9");
    const api = { get: vi.fn(async () => ({})), ...boundCopies };
    useConnection.setState({ api: api as never, runtimeSlot: "studio-files-chrome", authGeneration: 1 });
    render(<NativeDesktopShell overlayOpen={false} />);
    await waitFor(() => expect(document.querySelector("[data-studio-dock]")).toBeTruthy());

    fireEvent.doubleClick(screen.getByRole("button", { name: "Files" }));
    const files = screen.getByRole("dialog", { name: "Files window" });
    expect(within(files).queryByRole("toolbar", { name: "Files window" })).toBeNull();
    const own = within(files).getByTestId("files-own-chrome");
    expect(within(files).getAllByRole("button", { name: "Close" })).toHaveLength(1);
    expect(within(own).getByRole("button", { name: "Close" })).toBeTruthy();
    fireEvent.click(within(own).getByRole("button", { name: "Minimize" }));
    expect(screen.queryByRole("dialog", { name: "Files window" })).toBeNull();
  });

  it("keeps today's dock while studio_v2_ws9 is off", async () => {
    const api = { get: vi.fn(async () => ({})), ...boundCopies };
    useConnection.setState({ api: api as never, runtimeSlot: "studio-dock-off", authGeneration: 1 });
    render(<NativeDesktopShell overlayOpen={false} />);

    await waitFor(() => expect(studioFlags.read).toHaveBeenCalledWith("studio_v2_ws9"));
    expect(document.querySelector("[data-studio-dock]")).toBeNull();
    expect(screen.getByTestId("desktop-taskbar-files")).toBeTruthy();
  });

  it("keeps Files pinned in the static Dock section and marks it when the surface is open", () => {
    render(<NativeDesktopShell overlayOpen={false} />);

    const dock = screen.getByRole("navigation", { name: "Running apps" });
    const filesButton = dock.querySelector<HTMLButtonElement>("[data-testid='desktop-taskbar-files']");
    expect(filesButton).toBeTruthy();
    expect(filesButton?.parentElement?.querySelector("[data-taskbar-running-indicator]")).toBeNull();
    expect(dock.querySelector("[data-testid='desktop-taskbar-running-apps']")).toBeNull();

    fireEvent.doubleClick(screen.getByRole("button", { name: "Files" }));

    expect(filesButton?.parentElement?.querySelector("[data-taskbar-running-indicator]")).toBeTruthy();
    expect(dock.querySelector("[data-testid='desktop-taskbar-running-apps']")).toBeNull();

    fireEvent.click(getWindowControl("Files", "Close"));
    expect(filesButton?.parentElement?.querySelector("[data-taskbar-running-indicator]")).toBeNull();
    expect(filesButton?.isConnected).toBe(true);
  });

  it("does not reopen a closed Files surface after closing a later app", () => {
    render(<NativeDesktopShell overlayOpen={false} />);

    fireEvent.doubleClick(screen.getByRole("button", { name: "Files" }));
    fireEvent.click(getWindowControl("Files", "Close"));
    expect(screen.queryByRole("dialog", { name: "Files window" })).toBeNull();
  });

  it("focuses Dock apps instead of minimizing them, including tabbed apps from Desktop", async () => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);

    fireEvent.doubleClick(screen.getByRole("button", { name: "Terminal" }));
    const terminalTabId = useTabs.getState().activeTabId!;
    const dock = screen.getByRole("navigation", { name: "Running apps" });
    expect(dock.querySelector("[title='Terminal'] [data-desktop-app-icon-shine]")).toBeNull();
    fireEvent.click(dock.querySelector<HTMLButtonElement>("[title='Terminal']")!);
    expect(useDesktopSurfaces.getState().surfaces[terminalTabId]?.mode).toBe("window");
    expect(useTabs.getState().activeTabId).toBe(terminalTabId);

    fireEvent.click(getWindowControl("Terminal", "Maximize"));
    await selectDesktopViewAction("Show desktop");
    fireEvent.click(
      screen.getByRole("navigation", { name: "Running apps" })
        .querySelector<HTMLButtonElement>("[title='Terminal']")!,
    );

    expect(useDesktopSurfaces.getState().workspaceView).toBe("tabs");
    expect(screen.getByRole("tab", { name: "Terminal" }).getAttribute("aria-selected")).toBe("true");
  });

  it("maximizes a window into the tab strip and restores it as a window", () => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Files" }));
    const tabId = useTabs.getState().activeTabId!;

    fireEvent.click(getWindowControl("Files", "Maximize"));
    expect(screen.getByRole("tab", { name: "Files" }).getAttribute("aria-selected")).toBe("true");
    expect(useDesktopSurfaces.getState().surfaces[tabId]?.mode).toBe("tab");
    const surface = document.querySelector<HTMLElement>(`[data-desktop-surface="${tabId}"]`)!;
    expect(surface.style.inset).toBe("0px");

    fireEvent.doubleClick(screen.getByRole("tab", { name: "Files" }));
    expect(screen.getByRole("dialog", { name: "Files window" })).toBeTruthy();
    expect(useDesktopSurfaces.getState().surfaces[tabId]?.mode).toBe("window");
  });

  it("keeps the inert sidebar tab and windowed-dock launcher while moving the profile to the top bar", () => {
    render(<><NavigationHeader nativeDesktop /><NativeDesktopShell overlayOpen={false} /></>);

    const header = screen.getByRole("banner");
    expect(header.querySelector('[aria-label="Sidebar"]')).toBeTruthy();
    const dock = screen.getByRole("navigation", { name: "Running apps" });
    expect(dock.querySelector('[aria-label="Open App Launcher"]')).toBeTruthy();
    expect(header.textContent).toContain("Account");
    expect(dock.textContent).not.toContain("Account");
    expect(screen.queryByRole("button", { name: "Go back" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Go forward" })).toBeNull();
  });

  it("fills floating Browser windows and keeps resize targets outside native content", () => {
    render(<NativeDesktopShell overlayOpen={false} />);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Browser" }));

    const content = within(screen.getByRole("dialog", { name: "Browser window" })).getByTestId("desktop-surface-content-app");
    expect(content.style.paddingRight).toBe("");
    expect(content.style.paddingBottom).toBe("");
    const frame = content.closest("[data-os-window]")!;
    expect(frame.querySelector<HTMLElement>('[data-window-resize="e"]')?.style.right).toBe("-12px");
    expect(frame.querySelector<HTMLElement>('[data-window-resize="se"]')?.style.bottom).toBe("-24px");
  });

  it("keeps native app resize corners reachable at restored work-area boundaries", () => {
    render(<NativeDesktopShell overlayOpen={false} />);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Browser" }));
    const id = useTabs.getState().activeTabId!;
    act(() => useDesktopSurfaces.setState((state) => ({
      surfaces: { ...state.surfaces, [id]: { ...state.surfaces[id]!, bounds: { x: 0, y: 0, width: 1200, height: 700 } } },
    })));
    const frame = screen.getByRole("dialog", { name: "Browser window" });
    expect(frame.style.left).toBe("24px");
    expect(frame.style.top).toBe("24px");
    expect(Number.parseFloat(frame.style.left) + Number.parseFloat(frame.style.width) + 24).toBeLessThanOrEqual(1200);
    expect(Number.parseFloat(frame.style.top) + Number.parseFloat(frame.style.height) + 24)
      .toBeLessThanOrEqual(800 - NATIVE_DESKTOP_LAYOUT.taskbarReservedHeight - NATIVE_DESKTOP_LAYOUT.tabStripHeight);
    const content = within(screen.getByRole("dialog", { name: "Browser window" })).getByTestId("desktop-surface-content-app");
    expect(content.style.paddingLeft).toBe("");
    expect(content.style.paddingBottom).toBe("");
    vi.stubGlobal("PointerEvent", MouseEvent);
    const east = frame.querySelector<HTMLElement>('[data-window-resize="e"]')!;
    fireEvent.pointerDown(east, { button: 0, clientX: 1176, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 1400, clientY: 100 });
    fireEvent.pointerUp(window);
    expect(frame.style.left).toBe("24px");
    expect(frame.style.width).toBe("1152px");
    const moved = useDesktopSurfaces.getState().surfaces[id]!.bounds;
    expect(moved.x + moved.width + 24).toBe(1200);
    vi.unstubAllGlobals();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
    fireEvent(window, new Event("resize"));
    expect(Number.parseFloat(frame.style.left) + Number.parseFloat(frame.style.width) + 24).toBeLessThanOrEqual(900);
  });

  it("unmounts a closed root surface and reopens it from its desktop icon", () => {
    render(<NativeDesktopShell overlayOpen={false} />);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Browser" }));
    expect(screen.getByText("Browser content")).toBeTruthy();

    fireEvent.click(getWindowControl("Browser", "Close"));
    expect(screen.queryByText("Browser content")).toBeNull();
    fireEvent.doubleClick(screen.getByRole("button", { name: "Browser" }));
    expect(screen.getByText("Browser content")).toBeTruthy();
  });

  it("focuses the topmost visible surface after closing an active closable tab", () => {
    render(<NativeDesktopShell overlayOpen={false} />);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Browser" }));
    fireEvent.click(getWindowControl("Browser", "Minimize"));
    fireEvent.doubleClick(screen.getByRole("button", { name: "Files" }));
    act(() => {
      useTabs.getState().openTab({ kind: "app", slug: "notes", title: "Notes" });
    });
    const notesId = useTabs.getState().activeTabId!;

    fireEvent.click(getWindowControl("Notes", "Close"));

    expect(useTabs.getState().tabs.some((tab) => tab.id === notesId)).toBe(false);
    expect(useTabs.getState().tabs.find((tab) => tab.id === useTabs.getState().activeTabId)?.title).toBe("Files");
  });

  it("keeps inactive floating surfaces mounted while only the focused surface is interactive", () => {
    render(<NativeDesktopShell overlayOpen={false} />);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Chat" }));
    fireEvent.doubleClick(screen.getByRole("button", { name: "Terminal" }));

    const workWindow = screen.getByRole("dialog", { name: "Chat window" });
    const terminalWindow = screen.getByRole("dialog", { name: "Terminal window" });
    const workChrome = workWindow.querySelector<HTMLElement>('[data-os-window-chrome-placement="sidebar"]');
    const terminalChrome = terminalWindow.querySelector<HTMLElement>('[data-os-window-chrome-placement="sidebar"]');
    expect(workChrome?.style.gridTemplateColumns).toBe("240px minmax(0, 1fr) 0px");
    expect(within(workWindow).getByRole("button", { name: "Toggle Chat sidebar" }).getAttribute("aria-expanded")).toBe("true");
    expect(workChrome?.textContent).not.toContain("Chat");
    expect(terminalChrome?.style.width).toBe("280px");
    expect(terminalChrome?.textContent).not.toContain("Terminal");
    expect((terminalWindow.querySelector("[data-os-window-gesture-layer]") as HTMLElement).className).toContain("inset-0");
    expect(screen.getByText("Chat content")).toBeTruthy();
    expect(screen.getByText("Terminal content")).toBeTruthy();
    expect(screen.getByTestId("desktop-surface-content-work").hasAttribute("inert")).toBe(true);
    expect(screen.getByTestId("desktop-surface-content-terminals").hasAttribute("inert")).toBe(false);
  });

  it("uses an in-app drag handle instead of the native Electron titlebar region", () => {
    render(<NativeDesktopShell overlayOpen={false} />);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Files" }));
    const tabId = useTabs.getState().activeTabId!;
    const before = useDesktopSurfaces.getState().surfaces[tabId]!.bounds;

    const dragHandle = screen.getByTestId("desktop-window-drag-handle");
    expect(dragHandle.classList.contains("titlebar-drag")).toBe(false);
    expect(dragHandle.classList.contains("z-20")).toBe(true);
    expect(getWindowControl("Files", "Close").className).toContain("bg-[#ff5f57]");
    expect(getWindowControl("Files", "Minimize").className).toContain("bg-[#febc2e]");
    expect(getWindowControl("Files", "Maximize").className).toContain("bg-[#28c840]");
    expect(getWindowControl("Files", "Close").querySelector("svg")).toBeTruthy();
    expect(getWindowControl("Files", "Minimize").querySelector("svg")).toBeTruthy();
    expect(getWindowControl("Files", "Maximize").querySelector("svg")).toBeTruthy();

    fireEvent.pointerDown(dragHandle, { button: 0, clientX: 400, clientY: 180 });
    fireEvent.pointerMove(window, { clientX: 480, clientY: 225 });
    fireEvent.pointerUp(window);

    expect(useDesktopSurfaces.getState().surfaces[tabId]!.bounds).toMatchObject({
      x: before.x + 80,
      y: before.y + 45,
    });
  });

  it("stops an active drag when the surface unmounts", () => {
    const view = render(<NativeDesktopShell overlayOpen={false} />);
    fireEvent.doubleClick(screen.getByRole("button", { name: "Files" }));
    const tabId = useTabs.getState().activeTabId!;
    const before = useDesktopSurfaces.getState().surfaces[tabId]!.bounds;

    fireEvent.pointerDown(screen.getByTestId("desktop-window-drag-handle"), {
      button: 0,
      clientX: 400,
      clientY: 180,
      pointerId: 1,
    });
    view.unmount();
    fireEvent.pointerMove(window, { clientX: 520, clientY: 280, pointerId: 1 });

    expect(useDesktopSurfaces.getState().surfaces[tabId]!.bounds).toEqual(before);
  });
});
