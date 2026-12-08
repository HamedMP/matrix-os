// @vitest-environment jsdom
// Outcome: from Web Desktop, Web Canvas and Electron Desktop the view menu offers Studio when it's available.
// Fault detected (bugs/visual-desktop-topbar-view-switcher.md): the menu listed only Desktop and Canvas, so
// Studio was reachable only through ⌃⌘3 on Web and not at all on Electron.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopViewMenu } from "@matrix-os/ui";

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
});
