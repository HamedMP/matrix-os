import type { SessionRow } from "@/platform/feature";
import { create } from "zustand";

/**
 * The sidebar's session filter (the list-filter button next to "All computers"): show every
 * session, or only those that need the person, are working, or finished unseen. Kept for the
 * window's lifetime; the tree, counts and "Show more" all read the filtered rows.
 */
export type SessionFilter = "all" | "needs-you" | "working" | "done";
export const SESSION_FILTERS: readonly { id: SessionFilter; label: string }[] = [
  { id: "all", label: "All sessions" },
  { id: "needs-you", label: "Needs you" },
  { id: "working", label: "Working" },
  { id: "done", label: "Done, not seen" },
];
export const FILTER_CAPTION: Record<SessionFilter, string> = {
  all: "grouped by computer", "needs-you": "needs you", working: "working", done: "done, not seen",
};

export const useSessionFilter = create<{ filter: SessionFilter; set(filter: SessionFilter): void }>((set) => ({
  filter: "all",
  set: (filter) => set({ filter }),
}));

export function filterRows<T extends { row: Pick<SessionRow, "status" | "selected"> }>(rows: readonly T[], filter: SessionFilter): readonly T[] {
  if (filter === "all") return rows;
  // The open session stays listed so the person never loses where they are.
  return rows.filter(({ row }) => row.selected || row.status === filter);
}

/** Rows a collapsed-to-the-cap group still shows: the first `limit`, plus any later row that needs attention or is open. */
export const ROW_LIMIT = 8;
export function visibleRows<T extends Pick<SessionRow, "status" | "selected">>(rows: readonly T[], expanded: boolean, limit = ROW_LIMIT): { shown: readonly T[]; hidden: number } {
  if (expanded || rows.length <= limit + 1) return { shown: rows, hidden: 0 };
  const shown = rows.filter((row, index) => index < limit || row.selected || row.status === "needs-you" || row.status === "working" || row.status === "failed");
  return { shown, hidden: rows.length - shown.length };
}
