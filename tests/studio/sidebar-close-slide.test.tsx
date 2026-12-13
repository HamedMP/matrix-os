// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellLayout } from "../../packages/ui/src/studio/shell/ShellLayout";
import { SIDEBAR_CLOSE_MS } from "../../packages/ui/src/studio/shell/use-sidebar-close-slide";

// Hamed 2026-12-13: closing the sidebar felt harsh (the main area jumped left). Now only the main area's left edge
// moves from where it was (a clip; the right side stays) while the sidebar fades under it. Faults caught: no slide on close, a slide on open (which
// would show a gap), the closing state never clearing, and the slide starting from the wrong place.
let left = 340;
const animate = vi.fn(() => ({ cancel: vi.fn() }));
beforeEach(() => {
  vi.useFakeTimers();
  left = 340;
  animate.mockClear();
  Object.defineProperty(HTMLElement.prototype, "offsetLeft", { configurable: true, get() { return this.classList?.contains("st-shell-main") ? left : 0; } });
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  Object.defineProperty(HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const shell = (collapsed: boolean) => <ShellLayout titlebar={null} rail={null} sidebar={<div>Sidebar</div>} main={<div>Main</div>} statusBar={null} sidebarWidth={300} sidebarCollapsed={collapsed} />;

describe("closing the sidebar", () => {
  it("slides the main area from its old place and fades the sidebar, then settles", () => {
    const { container, rerender } = render(shell(false));
    left = 40;
    rerender(shell(true));
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.calls[0][0]).toEqual([{ clipPath: "inset(0px 0px 0px 300px round 12px)" }, { clipPath: "inset(0px 0px 0px 0px round 12px)" }]);
    const root = container.querySelector(".st-shell")!;
    expect(root.hasAttribute("data-sidebar-closing")).toBe(true);
    act(() => { vi.advanceTimersByTime(SIDEBAR_CLOSE_MS); });
    expect(root.hasAttribute("data-sidebar-closing")).toBe(false);
  });

  it("does not slide when the sidebar opens", () => {
    left = 40;
    const { rerender } = render(shell(true));
    left = 340;
    rerender(shell(false));
    expect(animate).not.toHaveBeenCalled();
  });
});
