import { inboxCandidates, inboxChipLabeler, inboxComputers, inboxItemsFrom, INBOX_LIMIT, sortInboxSection, type InboxCandidate, type InboxItem, type InboxPlace } from "./inbox-model.js";
import type { SidebarSources } from "./sidebar-model.js";
import { attentionStatusOf, lifecycleAttention, shelfLabel, SIDEBAR_STATUS_SHELVES, sidebarStatusShelf, type SidebarStatusShelf } from "./sidebar-shelves.js";

/**
 * Figma 97.6 "Status lens · Needs you queue" (`3604:743`; 97.2 `3617:2`: "A status header opens a queue page"): one
 * Status lens shelf across every computer, as Inbox rows. Built by the Inbox's own walk (`inboxCandidates`) over the
 * sidebar's sources, so a queue page, the Inbox and the sidebar never disagree. Pure.
 *
 * An item sits on its own shelf (`sidebarStatusShelf`; failed folds into Needs you, flagged). Like the sidebar's Live
 * zone, archived, snoozed and settled items are left out (effectiveAttention). Needs you and Review keep the Inbox's
 * order; Working, Idle and Done show the newest first. Chips follow the Inbox's rule.
 */

export interface QueueTab { id: SidebarStatusShelf; label: string; count: number }

export interface QueueModel {
  shelf: SidebarStatusShelf;
  label: string;
  items: readonly InboxItem[];
  total: number;
  counts: Record<SidebarStatusShelf, number>;
  /** 97.6's page tabs: the shelves with items, with Needs you and Review always, and the open shelf. */
  tabs: readonly QueueTab[];
  /** Distinct computers the shelf's items run on (the subline). */
  computers: number;
}

export interface QueueModelOptions {
  shelf: SidebarStatusShelf;
  now?: number;
  limit?: number;
  /** The owner's idleShelfDays (auto-settle); the contract default when absent. */
  idleSettleDays?: number;
  /** Every computer on the account, for the chip rule (2+ computers). */
  accountComputers?: readonly { id: string; label: string }[];
}

const SHELF_IDS: readonly string[] = SIDEBAR_STATUS_SHELVES.map((shelf) => shelf.id);

export function isSidebarStatusShelf(value: unknown): value is SidebarStatusShelf {
  return typeof value === "string" && SHELF_IDS.includes(value);
}

function placeOnShelf(now: number, idleSettleDays: number | undefined): InboxPlace<SidebarStatusShelf> {
  return ({ status, pr, lifecycle, updatedAt }) => {
    const attention = lifecycleAttention(lifecycle, { status: attentionStatusOf(status), updatedAt, pr }, { nowMs: now, idleSettleDays });
    if (attention.archived || attention.snoozed || attention.settled) return null;
    const { shelf, failed } = sidebarStatusShelf(status, pr);
    return { section: shelf, failed };
  };
}

const newestFirst = (a: InboxCandidate<string>, b: InboxCandidate<string>) => (Date.parse(b.since ?? "") || 0) - (Date.parse(a.since ?? "") || 0);

function sortShelf(shelf: SidebarStatusShelf, items: InboxCandidate<SidebarStatusShelf>[]): InboxCandidate<SidebarStatusShelf>[] {
  return shelf === "needs-you" || shelf === "review" ? sortInboxSection(shelf, items) : [...items].sort(newestFirst);
}

export function buildQueueModel(sources: SidebarSources, options: QueueModelOptions): QueueModel {
  const { shelf } = options;
  const now = options.now ?? sources.now;
  const limit = Math.max(0, options.limit ?? INBOX_LIMIT);
  const all = inboxCandidates(sources, placeOnShelf(now, options.idleSettleDays));
  const counts = Object.fromEntries(SIDEBAR_STATUS_SHELVES.map(({ id }) => [id, 0])) as Record<SidebarStatusShelf, number>;
  for (const item of all) counts[item.section] += 1;
  const sorted = sortShelf(shelf, all.filter((item) => item.section === shelf));
  const chip = inboxChipLabeler(inboxComputers(sources, options.accountComputers), sorted, false);
  const tabs = SIDEBAR_STATUS_SHELVES
    .filter(({ id }) => id === "needs-you" || id === "review" || id === shelf || counts[id] > 0)
    .map(({ id, label }) => ({ id, label, count: counts[id] }));
  return {
    shelf, label: shelfLabel(shelf), items: inboxItemsFrom(sorted.slice(0, limit), now, chip), total: sorted.length, counts, tabs,
    computers: new Set(sorted.flatMap((item) => (item.computerId ? [item.computerId] : []))).size,
  };
}
