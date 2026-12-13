import { useEffect, useEffectEvent } from "react";
import type { SidebarRow } from "../model/session-tree.js";
import { adjacentTerminalRow, terminalNavigationStep } from "../model/terminal-navigation.js";
import { isMacPlatform } from "../primitives/primitive-model.js";

/**
 * Herdr's Cmd+] / Cmd+[ (next / previous terminal in sidebar order) for Studio. The listener runs in the
 * capture phase, so the keys work while a terminal has focus and never reach the terminal's program.
 */
export function useTerminalNavigationKeys(rows: readonly SidebarRow[], currentKey: string | null, onOpen: (row: SidebarRow) => void): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const step = terminalNavigationStep(event, isMacPlatform() && !event.shiftKey);
    if (!step) return;
    const row = adjacentTerminalRow(rows, currentKey, step);
    if (!row) return;
    event.preventDefault();
    event.stopPropagation();
    onOpen(row);
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, []);
}
