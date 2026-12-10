import { useEffect, useState } from "react";
import type { ActivityInboxItem, InboxActionType, InboxTarget } from "@matrix-os/contracts/agents-orchestration";
import { AgentsClientError } from "./agents-client.js";
import { ApprovalCard } from "./ApprovalCard.js";
import { DeadlockCard } from "./DeadlockCard.js";
import { DecisionCard } from "./DecisionCard.js";
import type { InboxRowModel } from "./inbox-model.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import { resolveOpenTarget } from "./open-target.js";

const UNDO_MS = 5_000;

export interface InboxOpenHandler {
  /** `item` is absent when the target did not come from an inbox row (a spawn the person started). */
  (target: InboxTarget, context: { computerId: string; item?: ActivityInboxItem }): void;
}

interface Pending {
  row: InboxRowModel;
  label: string;
  next: ActivityInboxItem;
  timer: ReturnType<typeof setTimeout>;
}

/** Shared action handling: optimistic, 5 s undo for dismiss and snooze, stale answers kept visible. */
export function useInboxActions(store: AgentsInboxStore, onOpen: InboxOpenHandler) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  async function run(row: InboxRowModel, type: InboxActionType) {
    setNotice(null);
    if (type === "open") {
      onOpen(resolveOpenTarget(store, row.computerId, row.item.target), { computerId: row.computerId, item: row.item });
      return;
    }
    if (type === "nudge" || type === "interrupt") {
      const client = store.clientFor(row.computerId);
      if (!client) return;
      try {
        await client.inbox.act(row.item.id, { type, baseRevision: row.item.revision });
        setNotice(type === "nudge" ? "Nudged · it was asked for its status" : "Interrupted");
      } catch (error: unknown) {
        setNotice(error instanceof AgentsClientError && error.code === "stale_revision" ? "This item changed: review it again" :
          type === "nudge" ? "Couldn't nudge this agent. Select Nudge to try again." : "Couldn't interrupt this agent. Select Interrupt to try again.");
      }
      return;
    }
    if (type === "not_blocked") {
      try {
        await store.act(row.computerId, row.item, { type, baseRevision: row.item.revision });
        setNotice("Guesses for this agent are hidden for 30 minutes.");
      } catch (error: unknown) {
        setNotice(error instanceof AgentsClientError && error.code === "stale_revision"
          ? "This item changed. Review it again." : "Couldn't dismiss this guess. Try Not blocked again.");
      }
      return;
    }
    if (type !== "dismiss" && type !== "snooze") {
      // Approve, reply and friends arrive with their own layers (A2+): open the source instead.
      onOpen(resolveOpenTarget(store, row.computerId, row.item.target), { computerId: row.computerId, item: row.item });
      return;
    }
    try {
      const next = await store.act(row.computerId, row.item, type === "dismiss"
        ? { type: "dismiss", baseRevision: row.item.revision }
        : { type: "snooze", baseRevision: row.item.revision, hours: 24 });
      if (pending) clearTimeout(pending.timer);
      const timer = setTimeout(() => setPending((current) => (current?.next === next ? null : current)), UNDO_MS);
      setPending({ row, next, timer, label: type === "dismiss" ? "Dismissed" : "Snoozed for 1 day" });
    } catch (error: unknown) {
      const label = row.item.actions.find((action) => action.type === type)?.label
        ?? (type === "dismiss" ? "Dismiss" : "Snooze");
      setNotice(error instanceof AgentsClientError && error.code === "stale_revision"
        ? "This item changed: review it again"
        : `Couldn't ${type} this item. Select ${label} to try again.`);
    }
  }
  async function undo() {
    if (!pending) return;
    clearTimeout(pending.timer);
    setPending(null);
    try {
      await store.act(pending.row.computerId, pending.next, { type: "reopen", baseRevision: pending.next.revision });
    } catch (error: unknown) {
      setNotice(error instanceof AgentsClientError && error.code === "stale_revision" ? "It changed since: it is back in the list" : "Undo failed");
    }
  }
  return { run, undo, pending, notice };
}

/** The bound approval card for an approval item, on the computer that raised it. */
export function approvalFor(store: AgentsInboxStore, row: InboxRowModel, device: string, autoFocus = false, onSpaceTree?: (computerId: string) => void, cycleActionsTarget?: HTMLElement | null, onDismissCycle?: () => Promise<void>) {
  const client = store.clientFor(row.computerId);
  // 80.8: a deadlock item shows the cycle and how to break it.
  if (row.item.kind === "deadlock" && client) {
    const cycle = /^deadlock:([0-9a-f]{32})$/.exec(row.item.sourceRef);
    if (row.item.source === "watchdog" && cycle) return <DeadlockCard key={cycle[1]} client={client} cycleId={cycle[1]} actionsTarget={cycleActionsTarget ?? null} detectedAt={row.item.createdAt} computer={store.getSnapshot().find(c => c.computerId === row.computerId)}
      onSpaceTree={onSpaceTree ? () => onSpaceTree(row.computerId) : undefined}
      onDismiss={row.item.actions.some(action => action.type === "dismiss") ? onDismissCycle : undefined} />;
  }
  // 13.6: a decision gate shows its question and options.
  if (row.item.target.kind === "decision" && client) return <DecisionCard client={client} decisionId={row.item.target.decisionId} />;
  if (row.item.target.kind !== "approval" || !client) return undefined;
  return <ApprovalCard client={client} approvalId={row.item.target.approvalId} device={device} autoFocus={autoFocus} />;
}
