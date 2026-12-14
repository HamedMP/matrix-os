// @vitest-environment jsdom

import React from "react";
import { GettingStartedVisibilityProvider } from "@matrix-os/ui";
import * as Tooltip from "@radix-ui/react-tooltip";
import { act, cleanup, fireEvent, render as renderUI, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NavigationHeader from "../../desktop/src/renderer/src/features/mission-control/NavigationHeader";
import { useTabs } from "../../desktop/src/renderer/src/stores/tabs";
import { useUi } from "../../desktop/src/renderer/src/stores/ui";
import { useNativeDesktopMode } from "../../desktop/src/renderer/src/stores/native-desktop-mode";

function render(ui: React.ReactElement) {
  return renderUI(<GettingStartedVisibilityProvider scope="header-test">{ui}</GettingStartedVisibilityProvider>);
}

describe("Desktop navigation header", () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(navigator, "platform");
  const pristinePlatform = navigator.platform;

  function setPlatform(platform: string) {
    Object.defineProperty(navigator, "platform", { configurable: true, value: platform });
  }

  beforeEach(() => {
    useTabs.setState(useTabs.getInitialState(), true);
    useTabs.getState().ensureNavigationScope("runtime-a");
    useUi.setState(useUi.getInitialState(), true);
    useNativeDesktopMode.setState(useNativeDesktopMode.getInitialState(), true);
    Object.defineProperty(window, "operator", {
      configurable: true,
      value: { invoke: vi.fn(async () => ({ ok: true })), on: vi.fn() },
    });
  });

  afterEach(() => {
    cleanup();
    delete (window as { operator?: unknown }).operator;
    // jsdom serves `platform` from Navigator.prototype; drop the test-owned
    // override instead of leaving it for later tests.
    if (originalPlatform) Object.defineProperty(navigator, "platform", originalPlatform);
    else Reflect.deleteProperty(navigator, "platform");
    expect(navigator.platform).toBe(pristinePlatform);
  });

  // WS-14 (3733739f2b Linux): with Studio shown, the legacy header stayed mounted under it, so assistive tech
  // found a second Talk mic and the Desktop tabs. Studio's own titlebar is the only header then.
  it("renders nothing while Studio is the shown view, and returns when Desktop is", async () => {
    const { useStudioShell } = await import("../../desktop/src/renderer/src/stores/studio/studio-shell");
    const { useDesktopStudioGate } = await import("../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags");
    setPlatform("Linux x86_64");
    useDesktopStudioGate.setState({ shell: true });
    useStudioShell.setState({ hydrated: true, active: true });
    try {
      const { rerender } = render(<Tooltip.Provider><NavigationHeader /></Tooltip.Provider>);
      expect(screen.queryByRole("banner")).toBeNull();
      useStudioShell.setState({ active: false });
      rerender(<GettingStartedVisibilityProvider scope="header-test"><Tooltip.Provider><NavigationHeader /></Tooltip.Provider></GettingStartedVisibilityProvider>);
      expect(screen.getByRole("banner")).toBeTruthy();
    } finally {
      useDesktopStudioGate.setState({ shell: null });
      useStudioShell.setState({ hydrated: false, active: false });
    }
  });

  it("removes sidebar-only chrome for the native desktop shell", () => {
    setPlatform("MacIntel");
    render(<Tooltip.Provider><NavigationHeader /></Tooltip.Provider>);

    expect(screen.queryByRole("button", { name: "Collapse sidebar" })).toBeNull();
    expect(screen.getByRole("banner").style.gridTemplateColumns)
      .toBe("96px minmax(0, 1fr)");
  });

  it("starts Windows tabs at the left edge of the safe title bar area", () => {
    setPlatform("Win32");
    render(<Tooltip.Provider><NavigationHeader /></Tooltip.Provider>);

    expect(screen.getByRole("banner").style.gridTemplateColumns).toBe("minmax(0, 1fr)");
    expect(screen.getByRole("banner").style.background).toBe("var(--bg-sunken)");
    expect(screen.getByRole("tab", { name: "Sidebar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open account menu" })).toBeTruthy();
  });

  it("does not reserve a left control column on Linux", () => {
    setPlatform("Linux x86_64");
    render(<Tooltip.Provider><NavigationHeader /></Tooltip.Provider>);

    expect(screen.getByRole("banner").style.gridTemplateColumns).toBe("minmax(0, 1fr)");
    expect(screen.getByRole("banner").children).toHaveLength(1);
  });

  it("keeps the macOS traffic-light column as a hidden drag spacer", () => {
    setPlatform("MacIntel");
    render(<Tooltip.Provider><NavigationHeader /></Tooltip.Provider>);

    const banner = screen.getByRole("banner");
    expect(banner.style.background).toBe("color-mix(in srgb, var(--bg-sunken) 82%, transparent)");
    expect(banner.children).toHaveLength(2);
    expect(banner.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  });

  it("uses permanent workspace tabs instead of Browser breadcrumbs or actions in native desktop", () => {
    useTabs.getState().openTab({ kind: "home", title: "Browser", closable: false });
    render(<Tooltip.Provider><NavigationHeader /></Tooltip.Provider>);

    expect(screen.getByRole("tab", { name: "Desktop" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Actions for Browser" })).toBeNull();
  });

  it("toggles the native window when the titlebar background is double-clicked", () => {
    render(<Tooltip.Provider><NavigationHeader /></Tooltip.Provider>);

    fireEvent.doubleClick(screen.getByRole("banner"));

    expect(window.operator.invoke).toHaveBeenCalledWith("window:toggle-maximize", {});
  });

  it("does not toggle the native window when a titlebar tab is double-clicked", () => {
    render(<Tooltip.Provider><NavigationHeader /></Tooltip.Provider>);

    fireEvent.doubleClick(screen.getByRole("tab", { name: "Desktop" }));

    expect(window.operator.invoke).not.toHaveBeenCalledWith("window:toggle-maximize", {});
  });

  it("leaves the native titlebar drag region available for OS window gestures", () => {
    render(<Tooltip.Provider><NavigationHeader /></Tooltip.Provider>);

    expect(screen.getByRole("banner").classList.contains("titlebar-drag")).toBe(true);
    expect(screen.getByRole("tablist", { name: "Workspace tabs" })
      .classList.contains("titlebar-drag")).toBe(true);
  });

  // Hamed P0 (215a05d947): no way back to Studio from Desktop. The view menu lives in NavigationHeader, a
  // sibling of DesktopViewHost, so a context provided by DesktopViewHost never reached it.
  it("offers the Studio view row when a view host publishes Studio, even from outside its tree", async () => {
    const { usePublishStudioViewMenu } = await import("@matrix-os/ui/studio");
    const openStudio = vi.fn();
    function ViewHost() {
      usePublishStudioViewMenu(openStudio);
      return null;
    }
    render(<Tooltip.Provider><NavigationHeader /><ViewHost /></Tooltip.Provider>);
    const trigger = await screen.findByRole("tab", { name: "Desktop" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Studio view" }));
    expect(openStudio).toHaveBeenCalledTimes(1);
  });

  it("keeps the sidebar, Matrix and the view switch together at the front of the native titlebar", async () => {
    render(<Tooltip.Provider><NavigationHeader /></Tooltip.Provider>);

    const header = within(screen.getByRole("banner"));
    const sidebarTab = header.getByRole("tab", { name: "Sidebar" });
    const title = header.getByText("Matrix", { exact: true });
    const desktopTab = header.getByRole("tab", { name: "Desktop" });
    expect(sidebarTab.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(title.compareDocumentPosition(desktopTab) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sidebarTab.closest(".no-drag")).toBeTruthy();
    expect(desktopTab.closest(".no-drag")).toBeTruthy();
    expect(desktopTab.textContent).toBe("Desktop");
    expect(screen.getByRole("button", { name: "Open account menu" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Workspace mode" })).toBeNull();
    fireEvent.pointerDown(desktopTab, { button: 0, ctrlKey: false });
    const menu = await screen.findByRole("menu", { name: "View" });
    expect(menu.classList.contains("st-lib-view-menu")).toBe(true);
    await screen.findByRole("menuitemradio", { name: "Canvas view" });
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Canvas view" }));
    expect(useNativeDesktopMode.getState().mode).toBe("canvas");
    await waitFor(() => {
      expect(window.operator.invoke).toHaveBeenCalledWith("state:set", {
        key: "desktopShell",
        value: { mode: "canvas" },
      });
    });
    expect(desktopTab.textContent).toBe("Canvas");
  });

  it("drops the macOS lights inset in fullscreen and restores it when the native window leaves fullscreen", async () => {
    setPlatform("MacIntel");
    let publish: ((payload: { fullscreen: boolean }) => void) | undefined;
    let completeSnapshot: ((payload: { fullscreen: boolean }) => void) | undefined;
    const unsubscribe = vi.fn();
    vi.mocked(window.operator.on).mockImplementation((channel, listener) => {
      if (channel === "window:fullscreen-changed") publish = listener;
      return unsubscribe;
    });
    vi.mocked(window.operator.invoke).mockImplementation(async (channel) => {
      if (channel === "window:get-fullscreen") return new Promise(resolve => { completeSnapshot = resolve; });
      return { ok: true };
    });
    const view = render(<Tooltip.Provider><NavigationHeader /></Tooltip.Provider>);
    const banner = screen.getByRole("banner");
    expect(banner.style.gridTemplateColumns).toBe("96px minmax(0, 1fr)");
    expect(publish).toBeTypeOf("function");
    await act(async () => {
      publish?.({ fullscreen: true });
      completeSnapshot?.({ fullscreen: false });
    });
    expect(banner.style.gridTemplateColumns).toBe("minmax(0, 1fr)");
    act(() => publish?.({ fullscreen: false }));
    expect(banner.style.gridTemplateColumns).toBe("96px minmax(0, 1fr)");
    view.unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });

});
