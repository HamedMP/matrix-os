// Hamed (fresh app feedback, relayed by t14m): the Studio sidebar is adjustable on Web and Electron: drag the right
// edge (min 220, max 480), double-click resets, a keyboard separator, width persisted by the host. Both hosts render
// the shared ShellLayout and persist `onSidebarWidthChange` into their layout prefs.
// Faults caught: double-click not resetting to the default, keys not clamping, Home/End missing, a drag outside the
// bounds persisting an out-of-range width.
// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);
import { STUDIO_SIDEBAR_WIDTH } from "@matrix-os/contracts/studio";
import { ShellLayout } from "../../packages/ui/src/studio/shell/ShellLayout";

function renderLayout(width: number) {
  const onSidebarWidthChange = vi.fn();
  render(<ShellLayout titlebar={null} rail={null} sidebar={<div>sidebar</div>} main={<div>main</div>} statusBar={null} sidebarWidth={width} onSidebarWidthChange={onSidebarWidthChange} />);
  return { onSidebarWidthChange, handle: screen.getByRole("separator", { name: "Resize sidebar" }) };
}

describe("Studio sidebar resize", () => {
  it("exposes a focusable vertical separator with the 220–480 range and the current width", () => {
    const { handle } = renderLayout(300);
    expect(handle).toHaveAttribute("aria-orientation", "vertical");
    expect(handle).toHaveAttribute("aria-valuemin", "220");
    expect(handle).toHaveAttribute("aria-valuemax", "480");
    expect(handle).toHaveAttribute("aria-valuenow", "300");
    expect(handle).toHaveAttribute("tabindex", "0");
  });

  it("double-click resets to the default width", () => {
    const { handle, onSidebarWidthChange } = renderLayout(420);
    fireEvent.doubleClick(handle);
    expect(onSidebarWidthChange).toHaveBeenCalledWith(STUDIO_SIDEBAR_WIDTH.default);
  });

  it("arrow keys step by 16 within bounds; Home and End jump to min and max", () => {
    const { handle, onSidebarWidthChange } = renderLayout(470);
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(onSidebarWidthChange).toHaveBeenLastCalledWith(480);
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(onSidebarWidthChange).toHaveBeenLastCalledWith(454);
    fireEvent.keyDown(handle, { key: "Home" });
    expect(onSidebarWidthChange).toHaveBeenLastCalledWith(220);
    fireEvent.keyDown(handle, { key: "End" });
    expect(onSidebarWidthChange).toHaveBeenLastCalledWith(480);
  });

  it("a drag past the edges persists a clamped width once, on release", () => {
    const { handle, onSidebarWidthChange } = renderLayout(260);
    handle.setPointerCapture = vi.fn();
    fireEvent.pointerDown(handle, { clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 900, pointerId: 1 });
    expect(onSidebarWidthChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(handle, { clientX: 900, pointerId: 1 });
    expect(onSidebarWidthChange).toHaveBeenCalledTimes(1);
    expect(onSidebarWidthChange).toHaveBeenCalledWith(480);
  });
});
