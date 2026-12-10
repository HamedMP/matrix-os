import type { SidebarRow } from "./session-tree.js";

type SessionRow = Extract<SidebarRow, { type: "session" }>;

export interface NavigationKeyLike { code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }

/**
 * Herdr's next / previous terminal (spec 2706, `terminal-window.next`/`previous`): Cmd+] / Cmd+[ on macOS,
 * Ctrl+Shift+] / [ elsewhere. Any other modifier means another binding, so it is left alone.
 */
export function terminalNavigationStep(event: NavigationKeyLike, mac: boolean): 1 | -1 | null {
  if (event.code !== "BracketRight" && event.code !== "BracketLeft") return null;
  const exact = mac
    ? event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
    : event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey;
  if (!exact) return null;
  return event.code === "BracketRight" ? 1 : -1;
}

/** The terminal row `step` away from `currentKey` in sidebar order, wrapping; from nothing, the first or last. */
export function adjacentTerminalRow(rows: readonly SidebarRow[], currentKey: string | null, step: 1 | -1): SessionRow | null {
  // Agent rows stand for their terminal (`terminalKey`); inert rows (nothing to open) are skipped.
  const terminals = rows.filter((row): row is SessionRow => row.type === "session" && !row.inert && (row.session.kind === "terminal" || Boolean(row.terminalKey)));
  if (terminals.length === 0) return null;
  const index = currentKey ? terminals.findIndex((row) => row.key === currentKey || row.terminalKey === currentKey) : -1;
  if (index < 0) return step === 1 ? terminals[0]! : terminals.at(-1)!;
  return terminals[(index + step + terminals.length) % terminals.length]!;
}
