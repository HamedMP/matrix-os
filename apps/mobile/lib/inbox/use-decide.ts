import { useCallback, useState } from "react";
import { Platform } from "react-native";

import { useMobileClient } from "@/lib/client";
import type { ApprovalOption } from "@/lib/inbox/contract";
import { HITSTOP_MS, decisionRequest, viewForResult, type DecisionView } from "@/lib/inbox/decide";
import type { MergedInboxItem } from "@/lib/inbox/model";
import { successHaptic } from "@/lib/haptics";
import { useReduceMotion } from "@/lib/use-reduce-motion";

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

/** Insertion order is the decision order: keep the newest `count`. */
function keepNewest<T>(record: Record<string, T>, count: number): Record<string, T> {
  const keys = Object.keys(record);
  return keys.length <= count ? record : Object.fromEntries(keys.slice(keys.length - count).map((key) => [key, record[key] as T]));
}

/**
 * Approve and deny (MB-I4): the row paints in the same act, a short hitstop
 * plays (skipped under reduced motion), and the decision is sent at once
 * (open question 52, D16) with Undo until the agent resumes. One
 * clientRequestId per item, so a retry applies once.
 */
/** Decisions kept per Inbox (MB-I4): the newest stay; an in-flight one is never evicted. */
export const MAX_DECISION_VIEWS = 64;

/** Adds `view` at `key` and evicts the oldest settled views past the cap. */
export function withDecisionView(current: Record<string, DecisionView>, key: string, view: DecisionView): Record<string, DecisionView> {
  const next: Record<string, DecisionView> = { ...current };
  delete next[key];
  next[key] = view;
  const keys = Object.keys(next);
  let excess = keys.length - MAX_DECISION_VIEWS;
  for (const candidate of keys) {
    if (excess <= 0) break;
    if (candidate === key || next[candidate]?.phase === "sending") continue;
    delete next[candidate];
    excess -= 1;
  }
  return next;
}

export function useDecide(onSettled?: () => void) {
  const client = useMobileClient();
  const reduceMotion = useReduceMotion();
  const [views, setViews] = useState<Record<string, DecisionView>>({});
  // The item as it was when its decision applied: a refresh may strip its
  // approval or drop the row, and Undo still needs both (D16).
  const [decided, setDecided] = useState<Record<string, MergedInboxItem>>({});
  const [requestIds] = useState(() => new Map<string, string>());

  const decide = useCallback(async (item: MergedInboxItem, option: ApprovalOption) => {
    const key = `${item.computerId}/${item.id}`;
    setViews((current) => withDecisionView(current, key, { phase: "sending", option }));
    if (option !== "deny" && !reduceMotion) successHaptic();
    let requestId = requestIds.get(key);
    if (!requestId) {
      if (requestIds.size >= 512) requestIds.clear();
      requestId = newClientRequestId();
      requestIds.set(key, requestId);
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
      if (view.phase === "applied" && view.undo === "available") {
        setDecided((current) => ({ ...keepNewest(current, MAX_DECIDED - 1), [key]: item }));
      }
      onSettled?.();
    } catch (error: unknown) {
      console.warn("[inbox] decision failed", error instanceof Error ? error.name : typeof error);
      setViews((current) => withDecisionView(current, key, { phase: "failed", option }));
    }
  }, [client, onSettled, reduceMotion, requestIds]);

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
        requestIds.delete(key);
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
  }, [client, decided, onSettled, requestIds, views]);

  const viewOf = useCallback((item: MergedInboxItem): DecisionView | undefined => views[`${item.computerId}/${item.id}`], [views]);
  /** The item a decision applied to, while it can still be undone (the list may no longer have it). */
  const decidedItem = useCallback((computerId: string, itemId: string): MergedInboxItem | undefined => decided[`${computerId}/${itemId}`], [decided]);
  return { decide, undo, viewOf, decidedItem };
}
