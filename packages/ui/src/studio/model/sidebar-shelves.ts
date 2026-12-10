import {
  effectiveAttention, type AttentionItemFacts, type AttentionItemRef, type AttentionSettleReason, type AttentionState, type EffectiveAttention,
} from "@matrix-os/contracts/studio";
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

/** An item's pull request, when one is known (fid-files-office PR facts, `withSidebarPrFacts`); `url` opens it. */
export interface SidebarPrFact { state: "open" | "merged" | "closed"; url?: string }

/**
 * Snooze, settle and Archive facts (UX research CONFIRMED 14:3x; Inbox 97.9). The hosts fill them from the owner's
 * stored attention state (`withAttention`, studio.attention.get): a snoozed item waits on Snoozed until `snoozedUntil`
 * or, with `snooze: "until-reply"`, until it replies (`lastReplyAt` newer than `snoozedAt`); `settledAt` is when a done
 * item settled (visit, PR merge or idle days); `archivedAt` is sticky until unarchived. `item` names the attention item
 * (owner-scoped), so a derived settle can be persisted. Placement always goes through `effectiveAttention`.
 */
export interface SidebarLifecycleFacts {
  snoozedAt?: string | null;
  snoozedUntil?: string | null;
  snooze?: "until-reply" | null;
  settledAt?: string | null;
  settleReason?: AttentionSettleReason | null;
  archivedAt?: string | null;
  /** The item's last reply (a turn ending, a question); wakes an until-reply snooze. */
  lastReplyAt?: string | null;
  item?: AttentionItemRef;
}

const EPOCH = "1970-01-01T00:00:00.000Z";
const NO_ITEM: AttentionItemRef = { kind: "chat", computerId: "local", chatId: "none" };

/**
 * The stored state `effectiveAttention` reads, from lifecycle facts. Facts without a snooze or settle start (older
 * sources set only `snoozedUntil` / `snooze` / `settledAt`) read as snoozed or settled since the epoch.
 */
export function lifecycleAttentionState(lifecycle: SidebarLifecycleFacts | null | undefined): AttentionState | null {
  if (!lifecycle) return null;
  const snoozed = Boolean(lifecycle.snoozedUntil || lifecycle.snooze);
  return {
    item: lifecycle.item ?? NO_ITEM,
    snoozedAt: lifecycle.snoozedAt ?? (snoozed ? EPOCH : null),
    snoozedUntil: lifecycle.snoozedUntil ?? null,
    snooze: lifecycle.snooze ?? null,
    settledAt: lifecycle.settledAt ?? null,
    settleReason: lifecycle.settleReason ?? (lifecycle.settledAt ? "manual" : null),
    archivedAt: lifecycle.archivedAt ?? null,
    scopes: [], revision: 0, updatedAt: EPOCH,
  };
}

/** The attention status a Studio status stands for (offline, unknown and idle read as idle). */
export function attentionStatusOf(status: StudioStatusKind): AttentionItemFacts["status"] {
  return status === "needs-you" || status === "failed" || status === "working" || status === "done" ? status : "idle";
}

/** One item's placement: effectiveAttention over its lifecycle facts and what the host knows about it. */
export function lifecycleAttention(
  lifecycle: SidebarLifecycleFacts | null | undefined,
  facts: { status: AttentionItemFacts["status"]; updatedAt?: string | null; pr?: SidebarPrFact | null },
  options: { nowMs: number; idleSettleDays?: number },
): EffectiveAttention {
  return effectiveAttention(lifecycleAttentionState(lifecycle), {
    status: facts.status, lastActivityAt: facts.updatedAt ?? null, lastReplyAt: lifecycle?.lastReplyAt ?? null, ...(facts.pr ? { pr: facts.pr } : {}),
  }, options);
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

/** Roll-up words per shelf, for a collapsed row's accessible name. */
const ROLLUP_WORDS: Record<SidebarStatusShelf | "failed", string> = {
  "needs-you": "needs you", failed: "failed", review: "in review", working: "working", idle: "idle", done: "done",
};
const ROLLUP_ORDER = ["needs-you", "failed", "review", "working", "idle", "done"] as const;

/**
 * Slice 3 (ui-review): "1 needs you, 3 working" from one entry per hidden item, in shelf order (a failed item counts
 * as failed); undefined when nothing is hidden. Accessible names only: no visible roll-up badge (14:3x).
 */
export function sidebarRollup(entries: Iterable<{ status: StudioStatusKind; pr?: SidebarPrFact | null }>): string | undefined {
  const counts = new Map<SidebarStatusShelf | "failed", number>();
  for (const entry of entries) {
    const { shelf, failed } = sidebarStatusShelf(entry.status, entry.pr);
    const key = failed ? "failed" : shelf;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts = ROLLUP_ORDER.flatMap((key) => (counts.get(key) ? [`${counts.get(key)} ${ROLLUP_WORDS[key]}`] : []));
  return parts.length > 0 ? parts.join(", ") : undefined;
}

export function shelfLabel(shelf: SidebarStatusShelf): string {
  return SIDEBAR_STATUS_SHELVES.find((entry) => entry.id === shelf)?.label ?? shelf;
}
