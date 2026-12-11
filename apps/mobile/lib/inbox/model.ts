import type { InboxItem } from "@/lib/inbox/contract";

/** Items kept in memory per computer (spec 2794 §9). */
export const MAX_INBOX_ITEMS_PER_COMPUTER = 2_000;
/** A computer counts as answered only when its list is this fresh (MB-I2). */
export const INBOX_FRESH_MS = 60_000;

export type ComputerInboxState =
  | { kind: "loading" }
  | { kind: "error" }
  /** The computer runs a Matrix without the agents inbox (older bundle). */
  | { kind: "unsupported" }
  /** `complete: false`: the list was cut at the memory cap and more items exist. */
  | { kind: "ok"; items: InboxItem[]; asOf: number; complete?: boolean };

export interface MergedInboxItem extends InboxItem {
  computerId: string;
  computerLabel: string;
}

export interface MergedInbox {
  needsYou: MergedInboxItem[];
  earlier: MergedInboxItem[];
  /** Computers that answered within 60 s. */
  answered: number;
  /** Computers that did not (loading, failing, stale). */
  unreachable: string[];
  unsupported: string[];
  /** Computers whose list was cut at the memory cap: later items may need you. */
  partial: string[];
}

/** Needs-you first, oldest first, across every computer (MB-I1); the rest newest first under "Earlier". */
export function mergeInbox(
  computers: readonly { id: string; label: string }[],
  states: Readonly<Record<string, ComputerInboxState>>,
  now: number,
): MergedInbox {
  const needsYou: MergedInboxItem[] = [];
  const earlier: MergedInboxItem[] = [];
  const unreachable: string[] = [];
  const unsupported: string[] = [];
  const partial: string[] = [];
  let answered = 0;
  for (const computer of computers) {
    const state = states[computer.id];
    if (state?.kind === "unsupported") {
      unsupported.push(computer.label);
      continue;
    }
    if (state?.kind !== "ok") {
      unreachable.push(computer.label);
      continue;
    }
    if (now - state.asOf > INBOX_FRESH_MS) unreachable.push(computer.label);
    else answered += 1;
    if (state.complete === false) partial.push(computer.label);
    for (const item of state.items.slice(0, MAX_INBOX_ITEMS_PER_COMPUTER)) {
      const merged = { ...item, computerId: computer.id, computerLabel: computer.label };
      if (item.state === "needs_you" || item.state === "stalled" || item.state === "failed") needsYou.push(merged);
      else earlier.push(merged);
    }
  }
  needsYou.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  earlier.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
  return { needsYou, earlier, answered, unreachable, unsupported, partial };
}

/**
 * The empty state says only what is true now (MB-I2): "All caught up" needs
 * every computer to have answered within 60 s; otherwise it names who did not.
 */
export function inboxEmptyMessage(merged: MergedInbox): { title: string; detail: string; caughtUp: boolean } | null {
  if (merged.needsYou.length > 0) return null;
  const silent = [...merged.unreachable, ...merged.unsupported];
  if (merged.answered === 0 && silent.length === 0) {
    return { title: "No computers yet", detail: "Add a computer to see what your agents need.", caughtUp: false };
  }
  if (silent.length > 0) {
    const names = silent.slice(0, 2).join(", ") + (silent.length > 2 ? ` and ${silent.length - 2} more` : "");
    return {
      title: `${silent.length} ${silent.length === 1 ? "computer" : "computers"} unreachable: can't confirm`,
      detail: `Nothing needs you on ${merged.answered} of ${merged.answered + silent.length}. Not heard from: ${names}.`,
      caughtUp: false,
    };
  }
  if (merged.partial.length > 0) {
    return {
      title: `Can't confirm everything on ${merged.partial.slice(0, 2).join(", ")}${merged.partial.length > 2 ? ` and ${merged.partial.length - 2} more` : ""}`,
      detail: `Showing the newest ${MAX_INBOX_ITEMS_PER_COMPUTER.toLocaleString("en-US")} items. Open the computer to see the rest.`,
      caughtUp: false,
    };
  }
  return { title: "All caught up", detail: `Nothing needs you on ${merged.answered === 1 ? "your computer" : `all ${merged.answered} computers`}.`, caughtUp: true };
}

/** The row's one primary action (M/Inbox row `3212:226785`). */
export function primaryAction(item: InboxItem): "Review" | "Allow" | "Answer" | "Pick" | "Retry" | "Stop" | "Open" {
  const kind = item.kind.split(".").pop() ?? item.kind;
  if (kind === "wait_cycle") return "Stop";
  if (kind === "approval") return "Review";
  if (kind === "permission") return "Allow";
  if (kind === "question") return "Answer";
  if (kind === "race") return "Pick";
  if (item.state === "failed" || kind === "failed") return "Retry";
  return "Open";
}

export function needsYouCount(merged: MergedInbox): number {
  return merged.needsYou.filter((item) => item.state === "needs_you").length;
}

/** Whether Approve/Deny can still apply: before expiry and with a structured approval (APR-4). */
export function canDecide(item: InboxItem, now: number): boolean {
  return Boolean(item.approval) && (item.approval?.expiresAt ?? 0) > now;
}

export function ageLabel(createdAt: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - createdAt) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}
