// @vitest-environment jsdom

import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  desktopAppearanceForApp,
  WebDesktopSurface,
} from "@/components/desktop/WebDesktopSurface";
import {
  OS_VIEW_CORE_APP_FIXTURE,
  OS_VIEW_FIXED_APP_NAMES,
} from "../fixtures/os-view-parity";

const apps = [
  ...OS_VIEW_CORE_APP_FIXTURE.map((app) => ({
    name: app.name,
    path: app.path,
    iconUrl: `/icons/${app.id}.svg`,
  })),
  { name: "Browser", path: "apps/browser/index.html", iconUrl: "/icons/browser.svg" },
  { name: "Notes", path: "apps/notes/index.html", iconUrl: "/icons/notes.svg" },
  { name: "Whiteboard", path: "apps/whiteboard/index.html", iconUrl: "/icons/whiteboard.svg" },
  { name: "Calculator", path: "apps/calculator/index.html", iconUrl: "/icons/calculator.svg" },
];

const windows = [
  {
    id: "terminal-window",
    title: "Terminal",
    path: "__terminal__",
    x: 120,
    y: 80,
    width: 900,
    height: 620,
    minimized: false,
    zIndex: 3,
  },
];

describe("WebDesktopSurface", () => {
  it("loads launcher artwork from the explicitly selected computer and runtime", () => {
    const previous = window.location.href;
    window.history.replaceState({}, "", "/vm/pr-2406?runtime=pr-2406");
    try {
      render(<WebDesktopSurface apps={apps} windows={[]} fullscreenWindowId={null} launcherOpen={false}
        onOpenApp={vi.fn()} onOpenLauncher={vi.fn()} onOpenSettings={vi.fn()} onActivateWindow={vi.fn()}
        onCloseWindow={vi.fn()} onShowDesktop={vi.fn()} onToggleFullscreen={vi.fn()} />);
      expect(screen.getByRole("button", { name: "Open App Launcher" }).querySelector("img")?.getAttribute("src"))
        .toBe(`${window.location.origin}/vm/pr-2406/~runtime/pr-2406/icons/v3-app-gallery.png`);
    } finally { window.history.replaceState({}, "", previous); }
  });
  it("renders the native Desktop header without restoring the deprecated app menu", () => {
    render(
      <WebDesktopSurface
        apps={apps}
        windows={windows}
        fullscreenWindowId={null}
        launcherOpen={false}
        onOpenApp={vi.fn()}
        onOpenLauncher={vi.fn()}
        onOpenSettings={vi.fn()}
        onActivateWindow={vi.fn()}
        onCloseWindow={vi.fn()}
        onShowDesktop={vi.fn()}
        onToggleFullscreen={vi.fn()}
      >
        <div>window layer</div>
      </WebDesktopSurface>,
    );

    expect(screen.getByRole("navigation", { name: "Desktop apps" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Running apps" })).toBeTruthy();
    expect(screen.getByRole("banner")).toBeTruthy();
    expect(screen.getByRole("tablist", { name: "Workspace tabs" })).toBeTruthy();
    const header = within(screen.getByRole("banner"));
    const previews = header.getByRole("tab", { name: "Open app previews" });
    const brand = header.getByText("Matrix", { exact: true });
    const viewSwitch = header.getByRole("tab", { name: "Desktop" });
    expect(previews.compareDocumentPosition(brand) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(brand.compareDocumentPosition(viewSwitch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(viewSwitch.textContent).toBe("Desktop");
    expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
    expect(screen.queryByText("File")).toBeNull();
    expect(screen.queryByText("Edit")).toBeNull();
    expect(screen.queryByText("View")).toBeNull();
    expect(screen.queryByRole("button", { name: "Calculator" })).toBeNull();
    expect(screen.getByText("window layer")).toBeTruthy();
  });

  it("uses desktop icon activation and taskbar focus behavior", () => {
    const onOpenApp = vi.fn();
    const onActivateWindow = vi.fn();
    render(
      <WebDesktopSurface
        apps={apps}
        windows={windows}
        fullscreenWindowId={null}
        launcherOpen={false}
        onOpenApp={onOpenApp}
        onOpenLauncher={vi.fn()}
        onOpenSettings={vi.fn()}
        onActivateWindow={onActivateWindow}
        onCloseWindow={vi.fn()}
        onShowDesktop={vi.fn()}
        onToggleFullscreen={vi.fn()}
      />,
    );

    fireEvent.doubleClick(screen.getByRole("button", { name: "Terminal" }));
    expect(onOpenApp).toHaveBeenCalledWith("__terminal__", "Terminal");

    fireEvent.click(screen.getByRole("button", { name: "Focus Terminal" }));
    expect(onActivateWindow).toHaveBeenCalledWith("terminal-window");

    // Copy pass (visual-copy-desktop.md #2): names wrap to two lines, full name on hover.
    const whiteboard = screen.getByRole("button", { name: "Whiteboard" });
    const label = [...whiteboard.querySelectorAll("span")].find((span) => span.textContent === "Whiteboard")!;
    expect(label.className).toContain("line-clamp-2");
    expect(label.className).not.toContain("truncate");
    expect(whiteboard.getAttribute("title")).toBe("Whiteboard");
  });

  it("removes a configured Desktop icon from its context menu", async () => {
    const onRemoveDesktopIcon = vi.fn();
    render(
      <WebDesktopSurface
        apps={apps}
        windows={windows}
        fullscreenWindowId={null}
        launcherOpen={false}
        desktopIcons={[{ path: "__chat__", x: 20, y: 58 }]}
        onMoveDesktopIcon={vi.fn()}
        onRemoveDesktopIcon={onRemoveDesktopIcon}
        onOpenApp={vi.fn()}
        onOpenLauncher={vi.fn()}
        onOpenSettings={vi.fn()}
        onActivateWindow={vi.fn()}
        onCloseWindow={vi.fn()}
        onShowDesktop={vi.fn()}
        onToggleFullscreen={vi.fn()}
      />,
    );

    fireEvent.contextMenu(screen.getByRole("button", { name: "Chat" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove Chat from Desktop" }));
    expect(onRemoveDesktopIcon).toHaveBeenCalledWith("__chat__");
  });

  it("ships the Web Desktop fixture in parity order and deep-links Connect Apps to its Settings section", () => {
    const onOpenSettings = vi.fn();
    const onOpenApp = vi.fn();
    render(
      <WebDesktopSurface
        apps={apps}
        windows={windows}
        fullscreenWindowId={null}
        launcherOpen={false}
        onOpenApp={onOpenApp}
        onOpenLauncher={vi.fn()}
        onOpenSettings={onOpenSettings}
        onActivateWindow={vi.fn()}
        onCloseWindow={vi.fn()}
        onShowDesktop={vi.fn()}
        onToggleFullscreen={vi.fn()}
      />,
    );

    const desktop = screen.getByRole("navigation", { name: "Desktop apps" });
    expect(Array.from(desktop.querySelectorAll("button")).map((button) => button.getAttribute("aria-label")))
      .toEqual(OS_VIEW_FIXED_APP_NAMES);
    const vscodeIcon = screen.getByRole("button", { name: "VS Code" }).querySelector<HTMLElement>("[data-desktop-app-icon]");
    expect(vscodeIcon?.style.background).toBe("transparent");
    expect(vscodeIcon?.className).toContain("border-0 shadow-none");
    expect(vscodeIcon?.querySelector("img")?.getAttribute("src")).toBe("/vscode.png");

    fireEvent.doubleClick(screen.getByRole("button", { name: "Settings" }));
    expect(onOpenSettings).toHaveBeenLastCalledWith("agents-providers");
    fireEvent.doubleClick(screen.getByRole("button", { name: "Connect Apps" }));
    expect(onOpenSettings).toHaveBeenCalledWith("integrations");
    fireEvent.doubleClick(screen.getByRole("button", { name: "Notes" }));
    expect(onOpenApp).toHaveBeenCalledWith("apps/notes/index.html", "Notes");
  });

  it("keeps the dedicated Browser desktop icon when a custom app is also named Browser", () => {
    const onOpenApp = vi.fn();
    const customBrowser = {
      name: "Browser",
      path: "apps/browser-clone/index.html",
      iconUrl: "/icons/browser-clone.svg",
    };
    render(
      <WebDesktopSurface
        apps={[...apps.filter((app) => app.path !== "apps/browser/index.html"), customBrowser]}
        windows={windows}
        fullscreenWindowId={null}
        launcherOpen={false}
        onOpenApp={onOpenApp}
        onOpenLauncher={vi.fn()}
        onOpenSettings={vi.fn()}
        onActivateWindow={vi.fn()}
        onCloseWindow={vi.fn()}
        onShowDesktop={vi.fn()}
        onToggleFullscreen={vi.fn()}
      />,
    );

    fireEvent.doubleClick(screen.getByRole("button", { name: "Browser" }));

    expect(onOpenApp).toHaveBeenCalledWith("__browser__", "Browser");
    expect(onOpenApp).not.toHaveBeenCalledWith(customBrowser.path, customBrowser.name);
  });

  it("keeps the default Whiteboard icon when the app catalog omits Whiteboard", () => {
    render(
      <WebDesktopSurface
        apps={apps.filter((app) => app.path !== "apps/whiteboard/index.html")}
        windows={[]}
        fullscreenWindowId={null}
        launcherOpen={false}
        desktopIcons={[{ path: "apps/whiteboard/index.html", x: 20, y: 58 }]}
        onOpenApp={vi.fn()}
        onOpenLauncher={vi.fn()}
        onOpenSettings={vi.fn()}
        onActivateWindow={vi.fn()}
        onCloseWindow={vi.fn()}
        onShowDesktop={vi.fn()}
        onToggleFullscreen={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Whiteboard" })).toBeTruthy();
  });

  it("renders account, runtime, and support controls in the header action slot", () => {
    render(
      <WebDesktopSurface
        apps={apps}
        windows={windows}
        fullscreenWindowId={null}
        launcherOpen={false}
        headerActions={<button type="button">Account controls</button>}
        onOpenApp={vi.fn()}
        onOpenLauncher={vi.fn()}
        onOpenSettings={vi.fn()}
        onActivateWindow={vi.fn()}
        onCloseWindow={vi.fn()}
        onShowDesktop={vi.fn()}
        onToggleFullscreen={vi.fn()}
      />,
    );

    expect(screen.getByRole("banner").contains(screen.getByRole("button", { name: "Account controls" })))
      .toBe(true);
  });

  it("hides the launch bar and desktop icons while an app is maximized, like Electron Desktop", () => {
    const props = {
      apps, windows, launcherOpen: false, onOpenApp: vi.fn(), onOpenLauncher: vi.fn(), onOpenSettings: vi.fn(),
      onActivateWindow: vi.fn(), onCloseWindow: vi.fn(), onShowDesktop: vi.fn(), onToggleFullscreen: vi.fn(),
    };
    const view = render(<WebDesktopSurface {...props} fullscreenWindowId="terminal-window" />);
    expect(screen.queryByRole("navigation", { name: "Running apps" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Desktop apps" })).toBeNull();

    view.rerender(<WebDesktopSurface {...props} fullscreenWindowId={null} />);
    expect(screen.getByRole("navigation", { name: "Running apps" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Desktop apps" })).toBeTruthy();
  });

  it("keeps minimized apps in the taskbar as restore targets", () => {
    const onActivateWindow = vi.fn();
    render(
      <WebDesktopSurface
        apps={apps}
        windows={[{ ...windows[0], minimized: true }]}
        fullscreenWindowId={null}
        launcherOpen={false}
        onOpenApp={vi.fn()}
        onOpenLauncher={vi.fn()}
        onOpenSettings={vi.fn()}
        onActivateWindow={onActivateWindow}
        onCloseWindow={vi.fn()}
        onShowDesktop={vi.fn()}
        onToggleFullscreen={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Restore Terminal" }));
    expect(onActivateWindow).toHaveBeenCalledWith("terminal-window");
  });

  it("renders taskbar artwork at full size without a surrounding tile", () => {
    render(
      <WebDesktopSurface
        apps={apps}
        windows={windows}
        fullscreenWindowId={null}
        launcherOpen={false}
        onOpenApp={vi.fn()}
        onOpenLauncher={vi.fn()}
        onOpenSettings={vi.fn()}
        onActivateWindow={vi.fn()}
        onCloseWindow={vi.fn()}
        onShowDesktop={vi.fn()}
        onToggleFullscreen={vi.fn()}
      />,
    );

    const filesTile = screen.getByRole("button", { name: "Open Files" })
      .querySelector<HTMLElement>("[data-desktop-app-icon]");
    const terminalTile = screen.getByRole("button", { name: "Focus Terminal" })
      .querySelector<HTMLElement>("[data-desktop-app-icon]");

    for (const tile of [filesTile, terminalTile]) {
      expect(tile).toBeTruthy();
      expect(tile?.className).toContain("size-11");
      expect(tile?.className).not.toContain("rounded-[13px]");
      expect(tile?.style.background).toBe("transparent");
      expect(tile?.querySelector("img")?.className).toContain("size-full");
      expect(tile?.className).not.toContain("absolute");
    }

    const launcher = screen.getByRole("button", { name: "Open App Launcher" });
    expect(launcher.querySelector("span svg")).toBeNull();
    expect(launcher.querySelector("img")?.getAttribute("src")).toBe(`${window.location.origin}/icons/v3-app-gallery.png`);
    expect(launcher.querySelector("img")?.width).toBe(44);
    fireEvent.error(terminalTile!.querySelector("img")!);
    expect(terminalTile?.style.background).toBe("transparent");
    expect(terminalTile?.querySelector("svg")?.classList.contains("size-full")).toBe(true);

    expect(desktopAppearanceForApp(apps.find((app) => app.path === "__terminal__")!)).toMatchObject({
      color: "var(--surface-warning-emphasis, #E0AA52)",
      iconColor: "white",
    });
    expect(desktopAppearanceForApp(apps.find((app) => app.path === "__file-browser__")!)).toMatchObject({
      color: "var(--surface-brand-emphasis, #748E59)",
      iconColor: "white",
    });
  });

  it("keeps maximized apps in Workspace tabs and provides a restore action for each", () => {
    const onActivateWindow = vi.fn();
    const onToggleFullscreen = vi.fn();
    const chat = { ...windows[0]!, id: "chat-window", title: "Chat", path: "__chat__" };
    const files = { ...windows[0]!, id: "files-window", title: "Files", path: "__file-browser__" };
    const props = {
      apps,
      windows: [chat, files, ...windows],
      desktopMaximizedWindowIds: [chat.id, files.id],
      launcherOpen: false,
      onOpenApp: vi.fn(),
      onOpenLauncher: vi.fn(),
      onOpenSettings: vi.fn(),
      onActivateWindow,
      onCloseWindow: vi.fn(),
      onShowDesktop: vi.fn(),
      onToggleFullscreen,
    };
    const { rerender } = render(<WebDesktopSurface {...props} fullscreenWindowId={files.id} />);

    const chatTab = screen.getByRole("tab", { name: "Chat", selected: false });
    expect(screen.getByRole("tab", { name: "Files", selected: true })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Running apps" })).toBeNull();
    fireEvent.click(chatTab);
    expect(onActivateWindow).toHaveBeenCalledWith(chat.id);
    fireEvent.click(screen.getByRole("button", { name: "Restore Chat as window" }));
    expect(onToggleFullscreen).toHaveBeenCalledWith(chat.id);

    rerender(<WebDesktopSurface {...props} fullscreenWindowId={null} />);
    expect(screen.getByRole("tab", { name: "Desktop", selected: true })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Files", selected: false })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Running apps" })).toBeTruthy();
  });

  it("shows the desktop and exposes open-window previews from the header", () => {
    const onActivateWindow = vi.fn();
    const onCloseWindow = vi.fn();
    const onShowDesktop = vi.fn();
    render(
      <WebDesktopSurface
        apps={apps}
        windows={windows}
        fullscreenWindowId={null}
        launcherOpen={false}
        onOpenApp={vi.fn()}
        onOpenLauncher={vi.fn()}
        onOpenSettings={vi.fn()}
        onActivateWindow={onActivateWindow}
        onCloseWindow={onCloseWindow}
        onShowDesktop={onShowDesktop}
        onToggleFullscreen={vi.fn()}
      />,
    );

    fireEvent.pointerDown(screen.getByRole("tab", { name: "Desktop" }), { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Show desktop" }));
    expect(onShowDesktop).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("tab", { name: "Open app previews" }));
    expect(screen.getByRole("dialog", { name: "Open apps" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Preview Terminal" }));
    expect(onActivateWindow).toHaveBeenCalledWith("terminal-window");
    expect(screen.queryByRole("dialog", { name: "Open apps" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Open app previews" }));
    fireEvent.click(screen.getByRole("button", { name: "Close Terminal preview" }));
    expect(onCloseWindow).toHaveBeenCalledWith("terminal-window");
  });
});

it("keeps a saved moved-app placement visible and launches its manifest identity without changing its owner coordinates", async () => {
  const onOpenApp = vi.fn(); const onRemoveDesktopIcon = vi.fn();
  render(<WebDesktopSurface apps={[{ name: "Folio", path: "apps/folio/index.html", ownerPath: "apps/finance/ledger/index.html" } as typeof apps[number]]}
    windows={[]} fullscreenWindowId={null} launcherOpen={false}
    desktopIcons={[{ path: "apps/finance/ledger/index.html", x: 28, y: 58 }]}
    onOpenApp={onOpenApp} onRemoveDesktopIcon={onRemoveDesktopIcon}
    onOpenLauncher={vi.fn()} onOpenSettings={vi.fn()} onActivateWindow={vi.fn()}
    onCloseWindow={vi.fn()} onShowDesktop={vi.fn()} onToggleFullscreen={vi.fn()} />);
  const icon = screen.getByRole("button", { name: "Folio" });
  fireEvent.doubleClick(icon);
  expect(onOpenApp).toHaveBeenCalledWith("apps/folio/index.html", "Folio");
  fireEvent.contextMenu(icon);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove Folio from Desktop" }));
  expect(onRemoveDesktopIcon).toHaveBeenCalledWith("apps/finance/ledger/index.html");
});

it("preserves a placed manifest identity when a different app reuses its old folder", () => {
  render(<WebDesktopSurface apps={[
    { name: "Folio", path: "apps/folio/index.html", ownerPath: "apps/moved-ledger/index.html" },
    { name: "Other", path: "apps/other/index.html", ownerPath: "apps/folio/index.html" },
  ] as typeof apps} windows={[]} fullscreenWindowId={null} launcherOpen={false}
    desktopIcons={[{ path: "apps/folio/index.html", x: 28, y: 58 }]}
    onOpenApp={vi.fn()} onOpenLauncher={vi.fn()} onOpenSettings={vi.fn()} onActivateWindow={vi.fn()}
    onCloseWindow={vi.fn()} onShowDesktop={vi.fn()} onToggleFullscreen={vi.fn()} />);
  expect(screen.getByRole("button", { name: "Folio" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Other" })).toBeNull();
});
