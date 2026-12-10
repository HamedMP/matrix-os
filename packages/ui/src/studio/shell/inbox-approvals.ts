import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Check } from "lucide-react";
import type { AgentApproval } from "@matrix-os/contracts/agents-orchestration";
import { AgentsClientError } from "../../agents/agents-client.js";
import { approveOnce, pendingTerminalApproval } from "../../agents/approval-actions.js";
import type { ComputerInboxState } from "../../agents/inbox-model.js";
import type { SharedAgentsInbox } from "../../agents/shared-inbox.js";
import type { InboxItem } from "../model/inbox-model.js";
import type { AttentionNotify } from "./attention-actions.js";
import type { InboxAction } from "./StudioInbox.js";

/**
 * Inbox per-row actions, item 1 (WS-4 69bd57f7d4): a row whose terminal or agent has one pending approval offer on its
 * runtime slot loads that approval from the slot's own client, shows its exact summary, and offers Approve. Approve
 * submits the displayed approval through WS-4's `approveOnce` (its digest, session generation and revision); the
 * decision logic stays WS-4's. App copy only: no server text reaches the person.
 */

export interface InboxApprovalsAdapter {
  /** The surface's shared Agents inbox (the same store as the Agents page and toasts). */
  inbox: SharedAgentsInbox;
  /** This device for the decision record ("web", "electron"). */
  device: string;
  /** The runtime slot of a sidebar computer id; default: `computer:<slot>`'s slot. */
  runtimeSlotOf?: (computerId: string) => string | null;
}

export const INBOX_APPROVE_STALE = "Already decided on another device.";
export const INBOX_APPROVE_FAILED = "Couldn't approve. Try again.";

/** Approvals held at once (the visible offers); the oldest leave first. */
const MAX_LOADED = 64;
const EMPTY: readonly ComputerInboxState[] = [];
const emptySnapshot = () => EMPTY;
const noSubscribe = () => () => undefined;
const defaultSlotOf = (computerId: string) => (computerId.startsWith("computer:") ? computerId.slice("computer:".length) : null);

interface Offer { key: string; slot: string; approvalId: string }

function withCapped(map: ReadonlyMap<string, AgentApproval>, key: string, approval: AgentApproval): Map<string, AgentApproval> {
  const next = new Map(map);
  next.delete(key);
  next.set(key, approval);
  while (next.size > MAX_LOADED) next.delete(next.keys().next().value!);
  return next;
}

export interface InboxApprovals {
  /** The pending approval's summary for the row, when one is loaded. */
  detailFor(item: InboxItem): string | null;
  /** Approve, when the row's offer is pending with allow_once. */
  actionFor(item: InboxItem): InboxAction | null;
}

export function useInboxApprovals(adapter: InboxApprovalsAdapter | null | undefined, items: readonly InboxItem[], notify: AttentionNotify | undefined): InboxApprovals {
  const store = adapter ? adapter.inbox.store() : null;
  const snapshot = useSyncExternalStore(store ? store.subscribe : noSubscribe, store ? store.getSnapshot : emptySnapshot, emptySnapshot);
  const slotOf = adapter?.runtimeSlotOf ?? defaultSlotOf;
  const offerFor = useCallback((item: InboxItem): Offer | null => {
    const ref = item.terminalRef;
    const slot = ref ? ref.runtimeSlot ?? (item.computerId ? slotOf(item.computerId) : null) : null;
    if (!ref || !slot) return null;
    const offer = pendingTerminalApproval(snapshot, { runtimeSlot: slot, workspaceId: ref.workspaceId, tabId: ref.tabId });
    return offer ? { key: `${slot}|${offer.id}|${offer.revision}`, slot, approvalId: offer.target.approvalId } : null;
  }, [snapshot, slotOf]);
  const [loaded, setLoaded] = useState<ReadonlyMap<string, AgentApproval>>(() => new Map());
  const loadedRef = useRef(loaded);
  useEffect(() => { loadedRef.current = loaded; }, [loaded]);
  const pending = useRef(new Set<string>());
  const deciding = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const wanted = useMemo(() => items.flatMap((item) => offerFor(item) ?? []).slice(0, MAX_LOADED), [items, offerFor]);
  const wantedKey = wanted.map((offer) => offer.key).join("\n");
  useEffect(() => {
    if (!store) return;
    for (const offer of wanted) {
      if (loadedRef.current.has(offer.key) || pending.current.has(offer.key)) continue;
      const client = store.clientFor(offer.slot);
      if (!client) continue;
      pending.current.add(offer.key);
      client.approvals.get(offer.approvalId).then(
        (approval) => { if (mounted.current) setLoaded((current) => withCapped(current, offer.key, approval)); },
        (error: unknown) => { console.warn("[studio] inbox approval unavailable:", error instanceof AgentsClientError ? error.code : "unknown_error"); },
      ).finally(() => { pending.current.delete(offer.key); });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the offers' identity, not the array
  }, [store, wantedKey]);

  const approvalFor = useCallback((item: InboxItem) => {
    const offer = offerFor(item);
    const approval = offer ? loaded.get(offer.key) : undefined;
    return offer && approval?.state === "pending" ? { offer, approval } : null;
  }, [offerFor, loaded]);

  const device = adapter?.device ?? "studio";
  return useMemo<InboxApprovals>(() => ({
    detailFor: (item) => approvalFor(item)?.approval.actionSummary ?? null,
    actionFor: (item) => {
      const found = approvalFor(item);
      if (!found || !store || !found.approval.options.some((option) => option.decision === "allow_once")) return null;
      const { offer, approval } = found;
      return {
        id: "approve", label: "Approve", icon: Check, primary: true,
        run: () => {
          const client = store.clientFor(offer.slot);
          if (!client || deciding.current.has(offer.key)) return;
          deciding.current.add(offer.key);
          approveOnce(client, approval, device).then(
            (result) => { if (mounted.current) setLoaded((current) => withCapped(current, offer.key, result.approval)); },
            (error: unknown) => {
              if (error instanceof AgentsClientError && error.approval) {
                // The winning answer replaces the offer at once; the inbox reloads to drop it.
                notify?.error(INBOX_APPROVE_STALE);
                if (mounted.current) setLoaded((current) => withCapped(current, offer.key, error.approval!));
                store.retry(offer.slot);
                return;
              }
              console.warn("[studio] inbox approve failed:", error instanceof AgentsClientError ? error.code : "unknown_error");
              notify?.error(INBOX_APPROVE_FAILED);
            },
          ).finally(() => { deciding.current.delete(offer.key); });
        },
      };
    },
  }), [approvalFor, store, device, notify]);
}
