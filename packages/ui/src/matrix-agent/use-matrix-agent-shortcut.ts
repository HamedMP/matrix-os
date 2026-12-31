"use client";

import { useEffect } from "react";
import { useMatrixAgentStore } from "./matrix-agent-store.js";

/** A focused xterm keeps Ctrl+J (newline) and its other control chords. */
function isTerminalTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(".xterm, .xterm-helper-textarea"));
}

// swarm-stub: `agent.toggle` from the shortcut contract (hamed/sv2-shortcuts-contract).
// On Electron the main process announces it; on Web this listener is the binding.
/** ⌘J (Ctrl+J elsewhere) toggles the overlay. */
export function useMatrixAgentShortcut(enabled = true): void {
  const store = useMatrixAgentStore();
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "j" || !(event.metaKey || event.ctrlKey)) return;
      if (event.ctrlKey && isTerminalTarget(event.target)) return;
      event.preventDefault();
      store.toggle();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, store]);
}
