// @vitest-environment jsdom
import React, { useRef } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useTerminalFocusRequest } from "../../shell/src/components/terminal/useTerminalFocusRequest.js";

function FocusHarness({
  focus,
  focusRequestId,
  isFocused = true,
  suppressNativeKeyboard = false,
}: {
  focus: () => void;
  focusRequestId: number;
  isFocused?: boolean;
  suppressNativeKeyboard?: boolean;
}) {
  const terminalRef = useRef({ focus });
  useTerminalFocusRequest(terminalRef, focusRequestId, isFocused, suppressNativeKeyboard);
  return null;
}

function UnknownTerminalHarness({ terminal }: { terminal: unknown }) {
  const terminalRef = useRef<unknown>(terminal);
  useTerminalFocusRequest(terminalRef, 1, true, false);
  return null;
}

describe("useTerminalFocusRequest", () => {
  it("refocuses an already-focused terminal only for a new focus request", () => {
    const focus = vi.fn();
    const { rerender } = render(<FocusHarness focus={focus} focusRequestId={0} />);

    expect(focus).toHaveBeenCalledOnce();

    rerender(<FocusHarness focus={focus} focusRequestId={0} />);
    expect(focus).toHaveBeenCalledOnce();

    rerender(<FocusHarness focus={focus} focusRequestId={1} />);
    expect(focus).toHaveBeenCalledTimes(2);
  });

  it("does not claim native keyboard focus for inactive or mobile terminals", () => {
    const focus = vi.fn();
    const { rerender } = render(
      <FocusHarness focus={focus} focusRequestId={0} isFocused={false} />,
    );

    rerender(
      <FocusHarness focus={focus} focusRequestId={1} suppressNativeKeyboard />,
    );

    expect(focus).not.toHaveBeenCalled();
  });

  it("safely ignores a terminal ref that is not focusable yet", () => {
    expect(() => render(<UnknownTerminalHarness terminal={{}} />)).not.toThrow();
  });

  // Fault (QA :3890): a split's new pane asked for focus before its xterm existed, so focus never landed and the
  // next pane key (Ctrl+Shift+Enter zoom) reached no pane.
  it("focuses a terminal that is created shortly after the focus request", () => {
    vi.useFakeTimers();
    try {
      const focus = vi.fn();
      const ref: { current: unknown } = { current: null };
      function Late() { useTerminalFocusRequest(ref as React.RefObject<unknown>, 1, true, false); return null; }
      const view = render(<Late />);
      expect(focus).not.toHaveBeenCalled();
      ref.current = { focus };
      vi.advanceTimersByTime(200);
      expect(focus).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(5000);
      expect(focus).toHaveBeenCalledOnce();
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops waiting for a terminal that never appears, and on unmount", () => {
    vi.useFakeTimers();
    try {
      const focus = vi.fn();
      const ref: { current: unknown } = { current: null };
      function Late() { useTerminalFocusRequest(ref as React.RefObject<unknown>, 1, true, false); return null; }
      const view = render(<Late />);
      view.unmount();
      ref.current = { focus };
      vi.advanceTimersByTime(5000);
      expect(focus).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
