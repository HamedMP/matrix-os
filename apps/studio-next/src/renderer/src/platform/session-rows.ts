import { createElement, useEffect, type ReactNode } from "react";
import { create } from "zustand";
import type { SessionRow, SessionSource } from "./feature";
import { registry } from "./registry";

/**
 * Every feature's session rows (terminals, chats, agents), gathered ONCE per window.
 *
 * Calling each source's `useRows()` from every consumer (sidebar, status bar counts, palette)
 * multiplied their effects: on load the chat list was fetched six times. The shell mounts
 * <SessionRowsHost/> once; everyone else reads `useSessionRows()`.
 */
export interface SourceRows { sourceId: string; rows: readonly SessionRow[] }
interface SessionRowsState { rows: readonly SessionRow[]; bySource: readonly SourceRows[] }

export const useSessionRowsStore = create<SessionRowsState>(() => ({ rows: [], bySource: [] }));

/** All rows, in feature order. Stable between changes, so it is safe as a selector result. */
export function useSessionRows(): readonly SessionRow[] {
  return useSessionRowsStore((state) => state.rows);
}

/** The same rows, per source id ("terminals", "chat", "agents"), e.g. to group them by kind. */
export function useSessionRowsBySource(): readonly SourceRows[] {
  return useSessionRowsStore((state) => state.bySource);
}

const sameRows = (a: readonly SessionRow[], b: readonly SessionRow[]): boolean =>
  a.length === b.length && a.every((row, index) => {
    const other = b[index]!;
    return row === other || (
      row.id === other.id && row.title === other.title && row.status === other.status && row.computer === other.computer
      && row.meta === other.meta && row.metaTone === other.metaTone && row.selected === other.selected
      && row.icon === other.icon && row.project?.id === other.project?.id && row.project?.name === other.project?.name
      && row.project?.meta === other.project?.meta
    );
  });

/** Pure: does a new gather change what consumers see? Exported for tests. */
export function rowsChanged(previous: readonly SessionRow[], next: readonly SessionRow[]): boolean {
  return !sameRows(previous, next);
}

function Gather({ sources }: { sources: readonly SessionSource[] }): ReactNode {
  // The registry is fixed at build time, so this loop keeps a stable hook order.
  const rows: SessionRow[] = [];
  const bySource: SourceRows[] = [];
  for (const source of sources) {
    const own = source.useRows();
    rows.push(...own);
    bySource.push({ sourceId: source.id, rows: own });
  }
  useEffect(() => {
    if (rowsChanged(useSessionRowsStore.getState().rows, rows)) useSessionRowsStore.setState({ rows, bySource });
  });
  return null;
}

/** Mount once in the shell. */
export function SessionRowsHost(): ReactNode {
  return createElement(Gather, { sources: registry.sessionSources });
}
