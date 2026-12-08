// @vitest-environment jsdom
// Outcome: from Web Desktop, Web Canvas and Electron Desktop the view menu offers Studio when it's available.
// Fault detected (bugs/visual-desktop-topbar-view-switcher.md): the menu listed only Desktop and Canvas, so
// Studio was reachable only through ⌃⌘3 on Web and not at all on Electron.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopViewMenu } from "../../packages/ui/src/desktop-top-bar";
import { StudioViewMenuContext } from "../../packages/ui/src/studio/shell/StudioViewMenuContext";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  window.HTMLElement.prototype.releasePointerCapture = vi.fn();
});
afterEach(cleanup);

function open() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Workspace view" }), { key: "Enter" });
}

describe("DesktopViewMenu", () => {
  it("offers Studio when the host passes onStudio, and runs it", () => {
    const onStudio = vi.fn();
    render(<DesktopViewMenu mode="desktop" onModeChange={vi.fn()} onShowDesktop={vi.fn()} onStudio={onStudio} />);
    open();
    fireEvent.click(screen.getByRole("menuitem", { name: /Studio view/ }));
    expect(onStudio).toHaveBeenCalledTimes(1);
  });

  it("has no Studio row when Studio isn't available", () => {
    render(<DesktopViewMenu mode="desktop" onModeChange={vi.fn()} onShowDesktop={vi.fn()} />);
    open();
    expect(screen.getByRole("menuitemradio", { name: /Canvas view/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Studio view/ })).toBeNull();
  });

  it("uses the host-provided action and removes it when the host turns Studio off", () => {
    const openStudio = vi.fn();
    const menu = <DesktopViewMenu mode="desktop" onModeChange={vi.fn()} onShowDesktop={vi.fn()} />;
    const view = render(<StudioViewMenuContext.Provider value={openStudio}>{menu}</StudioViewMenuContext.Provider>);
    open();
    fireEvent.click(screen.getByRole("menuitem", { name: /Studio view/ }));
    expect(openStudio).toHaveBeenCalledOnce();
    view.rerender(<StudioViewMenuContext.Provider value={null}>{menu}</StudioViewMenuContext.Provider>);
    open();
    expect(screen.queryByRole("menuitem", { name: /Studio view/ })).toBeNull();
  });

  it("labels the current presentation and describes all three views when Studio is available", () => {
    render(<DesktopViewMenu mode="canvas" onModeChange={vi.fn()} onShowDesktop={vi.fn()} onStudio={vi.fn()} />);
    expect(screen.getByText("Matrix", { exact: true })).toBeVisible();
    expect(screen.getByRole("button", { name: "Workspace view" })).toHaveTextContent("Canvas");
    open();
    const menu = screen.getByRole("menu", { name: "View" });
    expect(within(menu).getByRole("menuitemradio", { name: "Canvas view" })).toHaveAttribute("aria-checked", "true");
    expect(within(menu).getByText("Windows, icons and a dock")).toBeVisible();
    expect(within(menu).getByText("Free-form board of grouped windows")).toBeVisible();
    expect(within(menu).getByText("Projects, tabs, terminals and agents")).toBeVisible();
    expect(within(menu).getByText("Chats, terminals and apps stay open when you switch.")).toBeVisible();
  });
});
