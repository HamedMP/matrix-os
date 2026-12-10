import type { StudioStatusKind } from "../icon-map.js";

/**
 * Then by: Status (Figma 97.2; UX research CONFIRMED by Hamed 14:3x): the inbox shelves inside each group, in this
 * order. Review holds items with an open PR; failed folds into Needs you with a red mark; snoozed items are hidden
 * until they wake (no shelf). The Status lens uses the same shelves as its groups. Empty shelves are not rendered.
 */
export const SIDEBAR_STATUS_SHELVES = [
  { id: "needs-you", label: "Needs you" },
  { id: "review", label: "Review" },
  { id: "working", label: "Working" },
  { id: "idle", label: "Idle" },
  { id: "done", label: "Done" },
] as const;

export type SidebarStatusShelf = (typeof SIDEBAR_STATUS_SHELVES)[number]["id"];

/** An item's pull request, when one is known. No source fills it yet (typed until one exists). */
export interface SidebarPrFact { state: "open" | "merged" | "closed" }

/**
 * Snooze and settle facts (UX research CONFIRMED 14:3x; Inbox 97.9). Typed until the data owners send them (WS-5
 * chats, WS-4 agents): a snoozed item waits on Snoozed until `snoozedUntil` or, with `snooze: "until-reply"`, until it
 * replies; `settledAt` is when a done item settled (visit, PR merge or 7 idle days).
 */
export interface SidebarLifecycleFacts {
  snoozedUntil?: string | null;
  snooze?: "until-reply" | null;
  settledAt?: string | null;
}

/**
 * The shelf a status sits on. Failed folds into Needs you, flagged so the row gets a red mark. An open PR puts the item
 * on Review unless it needs you.
 */
export function sidebarStatusShelf(status: StudioStatusKind, pr?: SidebarPrFact | null): { shelf: SidebarStatusShelf; failed: boolean } {
  if (status === "needs-you") return { shelf: "needs-you", failed: false };
  if (status === "failed") return { shelf: "needs-you", failed: true };
  if (pr?.state === "open") return { shelf: "review", failed: false };
  if (status === "working") return { shelf: "working", failed: false };
  if (status === "done") return { shelf: "done", failed: false };
  return { shelf: "idle", failed: false };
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
