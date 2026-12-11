"use client";

import { useEffect, type RefObject } from "react";

interface FocusableTerminal {
  focus(): void;
}

function isFocusableTerminal(value: unknown): value is FocusableTerminal {
  return (
    typeof value === "object" &&
    value !== null &&
    "focus" in value &&
    typeof value.focus === "function"
  );
}

/** A new pane's xterm is created after its first render: keep trying this long for it to appear. */
const FOCUS_WAIT_MS = 3000;
const FOCUS_RETRY_MS = 50;

export function useTerminalFocusRequest(
  terminalRef: RefObject<unknown>,
  focusRequestId: number,
  isFocused: boolean,
  suppressNativeKeyboard: boolean,
  viewportRef?: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    if (!isFocused || suppressNativeKeyboard) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let waited = 0;
    const attempt = () => {
      timer = null;
      const active = document.activeElement;
      if (viewportRef?.current?.contains(active) && active?.closest("[data-terminal-search]")) return;
      const terminal = terminalRef.current;
      if (isFocusableTerminal(terminal)) {
        terminal.focus();
        return;
      }
      // A split's new pane asks for focus before its terminal exists; without this the next pane key reaches no pane.
      if (waited >= FOCUS_WAIT_MS) return;
      waited += FOCUS_RETRY_MS;
      timer = setTimeout(attempt, FOCUS_RETRY_MS);
    };
    attempt();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [focusRequestId, isFocused, suppressNativeKeyboard, terminalRef, viewportRef]);
}
