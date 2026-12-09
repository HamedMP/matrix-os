// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DesktopWindow } from "@/components/desktop/DesktopWindow";
import { setWebComputerLabel, useWebComputerLabel } from "@/components/desktop/web-computer-label";
import { renderHook } from "@testing-library/react";
import type { AppWindow } from "@/hooks/useWindowManager";

vi.mock("@/components/AppViewer", () => ({ AppViewer: () => <div data-testid="app-viewer" /> }));
vi.mock("@/components/app-sites/AppSiteButton", () => ({ AppSiteButton: () => <button type="button">Publish app</button> }));
// Like the real Files explorer (Figma 36.1): it claims the window's controls and draws them itself.
vi.mock("@/components/file-browser/FileBrowser", async () => {
  const ReactModule = await import("react");
  const { useWindowChrome } = await import("@matrix-os/ui/desktop");
  return {
    FileBrowser: () => {
      const chrome = useWindowChrome();
      const claim = chrome?.claim;
      ReactModule.useLayoutEffect(() => claim?.(), [claim]);
      return <div data-testid="files-own-chrome">{chrome?.controls}</div>;
    },
  };
});

afterEach(() => {
  cleanup();
  act(() => setWebComputerLabel(null));
});

/**
 * bugs/visual-desktop-windows-and-dock.md item 1 (Web): Web Desktop windows had a centered title
 * only. While studio_v2_ws9 is on they get the Figma 8.3 / D-13 identity header that Electron has:
 * 36 px, traffic lights, app icon, title, computer name, the app's actions and a … window menu.
 */
function renderWindow(studioChrome?: { subtitle?: string }) {
  const win: AppWindow = { id: "sheets-1", title: "Sheets", path: "apps/sheets/index.html", x: 20, y: 20, width: 640, height: 480, minimized: false, zIndex: 10 };
  const handlers = { close: vi.fn(), minimize: vi.fn(), fullscreen: vi.fn() };
  const noop = vi.fn();
  render(<DesktopWindow win={win} chat={null} dockPosition="bottom" fullscreenWindowId={null}
    interacting={false} minimizingIds={new Set()} onAnimateMinimize={handlers.minimize} onCloseWindow={handlers.close}
    onDragEnd={noop} onDragMove={noop} onDragStart={noop} onFocusWindow={noop} onOpenWindow={noop}
    onResizeInteractionChange={noop} onToggleFullscreen={handlers.fullscreen} topInset={38}
    {...(studioChrome ? { studioChrome } : {})} />);
  return { win, handlers };
}

describe("Web Desktop window identity header", () => {
  it("is a 36 px left-aligned row with icon, title and computer name while Studio chrome is on", () => {
    renderWindow({ subtitle: "Build box" });
    const header = screen.getByRole("toolbar", { name: "Sheets window" });
    expect(header.style.height).toBe("36px");
    expect(within(header).getByText("Sheets").className).not.toContain("text-center");
    expect(within(header).getByText("Build box")).toBeTruthy();
    expect(header.querySelector("[data-desktop-app-icon]")).toBeTruthy();
    expect(within(header).getByRole("button", { name: "Close" })).toBeTruthy();
    expect(within(header).getByRole("button", { name: "Publish app" })).toBeTruthy();
  });

  it("offers Minimize, Zoom and Close from the … window menu", async () => {
    const { win, handlers } = renderWindow({ subtitle: "Build box" });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Window menu" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Zoom" }));
    expect(handlers.fullscreen).toHaveBeenCalledWith(win.id);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Window menu" }), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Minimize" }));
    expect(handlers.minimize).toHaveBeenCalledWith(win.id);
  });

  it("leaves out the computer name until it is known", () => {
    renderWindow({});
    const header = screen.getByRole("toolbar", { name: "Sheets window" });
    expect(header.textContent).toContain("Sheets");
    expect(header.textContent).not.toContain("undefined");
  });

  it("lets Files draw the window controls itself, with no second header (Figma 36.1)", () => {
    const win: AppWindow = { id: "files-1", title: "Files", path: "__file-browser__", x: 20, y: 20, width: 640, height: 480, minimized: false, zIndex: 10 };
    const close = vi.fn();
    const noop = vi.fn();
    render(<DesktopWindow win={win} chat={null} dockPosition="bottom" fullscreenWindowId={null}
      interacting={false} minimizingIds={new Set()} onAnimateMinimize={noop} onCloseWindow={close}
      onDragEnd={noop} onDragMove={noop} onDragStart={noop} onFocusWindow={noop} onOpenWindow={noop}
      onResizeInteractionChange={noop} onToggleFullscreen={noop} topInset={38} studioChrome={{ subtitle: "Build box" }} />);
    expect(screen.queryByRole("toolbar", { name: "Files window" })).toBeNull();
    const own = screen.getByTestId("files-own-chrome");
    expect(screen.getAllByRole("button", { name: "Close" })).toHaveLength(1);
    fireEvent.click(within(own).getByRole("button", { name: "Close" }));
    expect(close).toHaveBeenCalledWith(win.id);
  });

  it("keeps today's centered title bar while Studio chrome is off", () => {
    renderWindow();
    expect(screen.queryByRole("toolbar", { name: "Sheets window" })).toBeNull();
    expect(screen.getByText("Sheets").className).toContain("text-center");
  });
});

describe("Web computer name for window chrome", () => {
  it("starts unknown and follows the top bar's computer menu", () => {
    const { result } = renderHook(() => useWebComputerLabel());
    expect(result.current).toBeNull();
    act(() => setWebComputerLabel("Main computer"));
    expect(result.current).toBe("Main computer");
  });
});
