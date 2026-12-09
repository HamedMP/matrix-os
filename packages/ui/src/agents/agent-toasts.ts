import { useEffect, useMemo, useState } from "react";
import { inboxPill, isNeedsYou } from "@matrix-os/contracts/agents-orchestration";
import { inboxRows, type InboxRowModel } from "./inbox-model.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import { useAgentsInbox } from "./use-agents-inbox.js";

/** Done and Failed fold into Activity after this (INB-9). */
export const AGENT_TOAST_AUTO_DISMISS_MS = 6_000;
/** Most toasts on screen at once; the rest are behind "Open the inbox · N". */
export const AGENT_TOAST_MAX_VISIBLE = 3;
const MAX_TRACKED = 1_024;
/**
 * Sources whose surface already toasts the same condition: terminal status has
 * the terminal attention card, so one item never shows two toasts (INB-9).
 */
const ALREADY_TOASTED = new Set(["terminal"]);

function bounded(set: ReadonlySet<string>, add: Iterable<string>): Set<string> {
  const next = new Set(set);
  for (const id of add) next.add(id);
  while (next.size > MAX_TRACKED) {
    const oldest = next.values().next().value;
    if (oldest === undefined) break;
    next.delete(oldest);
  }
  return next;
}

export interface AgentToasts {
  /** Newest first, at most three. */
  toasts: InboxRowModel[];
  /** Every open needs-you item, for the "Open the inbox · N" footer. */
  needsYou: number;
  dismiss(itemId: string): void;
}

/**
 * The toast queue every surface's notification host renders (34.5): items that
 * arrive while the app is open, once each, until handled anywhere. What was
 * already open when the inbox loaded is in the inbox, not a burst of toasts.
 */
export function useAgentToasts(store: AgentsInboxStore): AgentToasts {
  const computers = useAgentsInbox(store);
  // What each computer already held when it first loaded: those are in the inbox, not toasts.
  const [seen, setSeen] = useState<{ ready: ReadonlySet<string>; baseline: ReadonlySet<string> }>(() => ({ ready: new Set(), baseline: new Set() }));
  const { ready: readyComputers, baseline } = seen;
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const rows = useMemo(() => inboxRows(computers), [computers]);

  useEffect(() => {
    setSeen((current) => {
      const newlyReady = computers.filter((computer) => computer.status === "ready" && !current.ready.has(computer.computerId));
      if (newlyReady.length === 0) return current;
      return {
        ready: bounded(current.ready, newlyReady.map((computer) => computer.computerId)),
        baseline: bounded(current.baseline, newlyReady.flatMap((computer) => Object.keys(computer.items))),
      };
    });
  }, [computers]);

  const toasts = useMemo(() => rows.filter((row) => readyComputers.has(row.computerId) && !baseline.has(row.item.id)
    && !dismissed.has(row.item.id) && !ALREADY_TOASTED.has(row.item.source)).slice(0, AGENT_TOAST_MAX_VISIBLE), [rows, baseline, dismissed, readyComputers]);
  const needsYou = useMemo(() => rows.filter((row) => isNeedsYou(row.item.kind)).length, [rows]);

  useEffect(() => {
    const folding = toasts.filter((row) => inboxPill(row.item.kind) === "done" || inboxPill(row.item.kind) === "failed");
    if (folding.length === 0) return;
    const timer = setTimeout(() => setDismissed((current) => bounded(current, folding.map((row) => row.item.id))), AGENT_TOAST_AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [toasts]);

  return {
    toasts,
    needsYou,
    dismiss: (itemId) => setDismissed((current) => bounded(current, [itemId])),
  };
}
