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
  const [requestIds] = useState(() => new Map<string, string>());

  const decide = useCallback(async (item: MergedInboxItem, option: ApprovalOption) => {
    const key = `${item.computerId}/${item.id}`;
    setViews((current) => ({ ...current, [key]: { phase: "sending", option } }));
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
      setViews((current) => ({ ...current, [key]: viewForResult(option, result) }));
      onSettled?.();
    } catch (error: unknown) {
      console.warn("[inbox] decision failed", error instanceof Error ? error.name : typeof error);
      setViews((current) => ({ ...current, [key]: { phase: "failed", option } }));
    }
  }, [client, onSettled, reduceMotion, requestIds]);

  /** Undo an applied approval while the agent has not resumed (D16). A conflict means it already acted. */
  const undo = useCallback(async (item: MergedInboxItem): Promise<"revoked" | "conflict" | "failed"> => {
    const key = `${item.computerId}/${item.id}`;
    const view = views[key];
    const approvalId = item.approval?.approvalId;
    if (!view || view.phase !== "applied" || !view.decisionId || !view.revision || view.undo !== "available" || !approvalId) return "failed";
    const decisionId = view.decisionId;
    const revision = view.revision;
    setViews((current) => ({ ...current, [key]: { ...view, undo: "undoing" } }));
    try {
      const result = await client.computer(item.computerId).agents.approvals.revoke(approvalId, { decisionId, revision, device: DEVICE_LABEL });
      if (result.outcome === "revoked") {
        // The approval is pending again; a new decision gets a new clientRequestId.
        requestIds.delete(key);
        setViews((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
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
  }, [client, onSettled, requestIds, views]);

  const viewOf = useCallback((item: MergedInboxItem): DecisionView | undefined => views[`${item.computerId}/${item.id}`], [views]);
  return { decide, undo, viewOf };
}
