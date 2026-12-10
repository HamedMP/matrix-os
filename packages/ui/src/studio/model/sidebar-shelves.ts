import type { StudioStatusKind } from "../icon-map.js";

/**
 * Then by: Status (slice 1b, Figma 97.2): the subheaders inside each group, in this order. One constant so the set can
 * be swapped in one place (pending: Needs you · Review · Working · Idle · Done, research/ux-organization-synthesis.md).
 * The Status lens uses the same shelves as its groups. Empty shelves are not rendered.
 */
export const SIDEBAR_STATUS_SHELVES = [
  { id: "needs-you", label: "Needs you" },
  { id: "running", label: "Running" },
  { id: "idle", label: "Idle" },
  { id: "done", label: "Done" },
] as const;

export type SidebarStatusShelf = (typeof SIDEBAR_STATUS_SHELVES)[number]["id"];

/** The shelf a status sits on. Failed folds into Needs you, flagged so the row gets a red mark. */
export function sidebarStatusShelf(status: StudioStatusKind): { shelf: SidebarStatusShelf; failed: boolean } {
  switch (status) {
    case "needs-you": return { shelf: "needs-you", failed: false };
    case "failed": return { shelf: "needs-you", failed: true };
    case "working": return { shelf: "running", failed: false };
    case "done": return { shelf: "done", failed: false };
    default: return { shelf: "idle", failed: false };
  }
}

const RANK: Record<SidebarStatusShelf, number> = Object.fromEntries(SIDEBAR_STATUS_SHELVES.map((shelf, index) => [shelf.id, index])) as Record<SidebarStatusShelf, number>;

/** The more urgent of two shelves (earlier in SIDEBAR_STATUS_SHELVES). */
export function urgentShelf(a: SidebarStatusShelf, b: SidebarStatusShelf): SidebarStatusShelf {
  return RANK[a] <= RANK[b] ? a : b;
}

export function shelfRank(shelf: SidebarStatusShelf): number {
  return RANK[shelf];
}

export function shelfLabel(shelf: SidebarStatusShelf): string {
  return SIDEBAR_STATUS_SHELVES.find((entry) => entry.id === shelf)?.label ?? shelf;
}
