import { useCallback, useState } from "react";
import { Platform } from "react-native";

import { useMobileClient } from "@/lib/client";
import type { ApprovalOption } from "@/lib/inbox/contract";
import { HITSTOP_MS, decisionRequest, viewForResult, type DecisionView } from "@/lib/inbox/decide";
import { MAX_DECISION_VIEWS, decisionRequestKey, decisionScopeOf, decisionViewApplies, keepNewest, withDecisionView, type DecisionScope } from "@matrix-os/contracts/mobile";
import type { MergedInboxItem } from "@/lib/inbox/model";
import { successHaptic } from "@/lib/haptics";
import { useReduceMotion } from "@/lib/use-reduce-motion";

export { MAX_DECISION_VIEWS, withDecisionView };

/** "Already answered on iPhone" on other surfaces. */
const DEVICE_LABEL = Platform.OS === "ios" ? "iPhone" : Platform.OS === "android" ? "Android phone" : "phone";

function newClientRequestId(): string {
  const random = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID;
  if (typeof random === "function") return random.call(globalThis.crypto);
  // RFC 4122 v4 from Math.random as a fallback; the gateway only needs uniqueness per decision.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const value = Math.floor(Math.random() * 16);
    return (char === "x" ? value : (value & 0x3) | 0x8).toString(16);
  });
}

const MAX_DECIDED = 64;

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}


/**
 * Approve and deny (MB-I4): the row paints in the same act, a short hitstop
 * plays (skipped under reduced motion), and the decision is sent at once
 * (open question 52, D16) with Undo until the agent resumes. One
 * clientRequestId per item, so a retry applies once.
 */
export function useDecide(onSettled?: () => void) {
  const client = useMobileClient();
  const reduceMotion = useReduceMotion();
  const [views, setViews] = useState<Record<string, DecisionView>>({});
  // The item as it was when its decision applied: a refresh may strip its
  // approval or drop the row, and Undo still needs both (D16).
  const [decided, setDecided] = useState<Record<string, MergedInboxItem>>({});
  const [requestIds] = useState(() => new Map<string, string>());
  // The approval and revision each view answered: a reopened approval asks again (Codex run 3 P1-5).
  const [scopes] = useState(() => new Map<string, DecisionScope>());

  const decide = useCallback(async (item: MergedInboxItem, option: ApprovalOption) => {
    const key = `${item.computerId}/${item.id}`;
    const scope = decisionScopeOf(item);
    if (scope) {
      scopes.delete(key);
      if (scopes.size >= 512) scopes.delete(scopes.keys().next().value as string);
      scopes.set(key, scope);
    }
    const requestKey = scope ? decisionRequestKey(key, scope) : key;
    setViews((current) => withDecisionView(current, key, { phase: "sending", option }));
    if (option !== "deny" && !reduceMotion) successHaptic();
    let requestId = requestIds.get(requestKey);
    if (!requestId) {
      if (requestIds.size >= 512) requestIds.clear();
      requestId = newClientRequestId();
      requestIds.set(requestKey, requestId);
    }
    const settle = reduceMotion ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, HITSTOP_MS));
    try {
      const approvalId = item.approval?.approvalId;
      if (!approvalId) throw new Error("Not an approval");
      const [result] = await Promise.all([
        client.computer(item.computerId).agents.approvals.decide(approvalId, decisionRequest(item, option, requestId, DEVICE_LABEL)),
        settle,
      ]);
      const view = viewForResult(option, result);
      setViews((current) => withDecisionView(current, key, view));
      // Kept while Undo is possible, and after a lost race so the detail still says what won once the
      // refresh drops the row (Codex run 4 P1-3). A newer pending revision in the list replaces it.
      if ((view.phase === "applied" && view.undo === "available") || view.phase === "elsewhere") {
        setDecided((current) => ({ ...keepNewest(current, MAX_DECIDED - 1), [key]: item }));
      }
      // A changed request is a new question: the next tap is a new decision with its own id.
      if (view.phase === "changed") requestIds.delete(requestKey);
      onSettled?.();
    } catch (error: unknown) {
      console.warn("[inbox] decision failed", error instanceof Error ? error.name : typeof error);
      setViews((current) => withDecisionView(current, key, { phase: "failed", option }));
    }
  }, [client, onSettled, reduceMotion, requestIds, scopes]);

  /** Undo an applied approval while the agent has not resumed (D16). A conflict means it already acted. */
  const undo = useCallback(async (item: MergedInboxItem): Promise<"revoked" | "conflict" | "failed"> => {
    const key = `${item.computerId}/${item.id}`;
    const view = views[key];
    const approvalId = decided[key]?.approval?.approvalId ?? item.approval?.approvalId;
    if (!view || view.phase !== "applied" || !view.decisionId || !view.revision || view.undo !== "available" || !approvalId) return "failed";
    const decisionId = view.decisionId;
    const revision = view.revision;
    setViews((current) => ({ ...current, [key]: { ...view, undo: "undoing" } }));
    try {
      const result = await client.computer(item.computerId).agents.approvals.revoke(approvalId, { decisionId, revision, device: DEVICE_LABEL });
      if (result.outcome === "revoked") {
        // The approval is pending again; a new decision gets a new clientRequestId.
        const scope = scopes.get(key);
        requestIds.delete(scope ? decisionRequestKey(key, scope) : key);
        setViews((current) => without(current, key));
        setDecided((current) => without(current, key));
        onSettled?.();
        return "revoked";
      }
      setViews((current) => ({ ...current, [key]: { ...view, undo: "gone" } }));
      return "conflict";
    } catch (error: unknown) {
      console.warn("[inbox] undo failed", error instanceof Error ? error.name : typeof error);
      setViews((current) => ({ ...current, [key]: { ...view, undo: "available" } }));
      return "failed";
    }
  }, [client, decided, onSettled, requestIds, scopes, views]);

  const viewOf = useCallback((item: MergedInboxItem): DecisionView | undefined => {
    const key = `${item.computerId}/${item.id}`;
    const view = views[key];
    return view && decisionViewApplies(view, scopes.get(key), item) ? view : undefined;
  }, [scopes, views]);
  /** The item a decision applied to, while it can still be undone (the list may no longer have it). */
  const decidedItem = useCallback((computerId: string, itemId: string): MergedInboxItem | undefined => decided[`${computerId}/${itemId}`], [decided]);
  return { decide, undo, viewOf, decidedItem };
}
