import { useCallback, useState } from "react";

import { useMobileClient } from "@/lib/client";
import type { ApprovalOption } from "@/lib/inbox/contract";
import { HITSTOP_MS, decisionRequest, viewForResult, type DecisionView } from "@/lib/inbox/decide";
import type { MergedInboxItem } from "@/lib/inbox/model";
import { successHaptic } from "@/lib/haptics";
import { useReduceMotion } from "@/lib/use-reduce-motion";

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
 * (open question 52). One clientRequestId per item, so a retry applies once.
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
        client.computer(item.computerId).agents.approvals.decide(approvalId, decisionRequest(item, option, requestId)),
        settle,
      ]);
      setViews((current) => ({ ...current, [key]: viewForResult(option, result) }));
      onSettled?.();
    } catch (error: unknown) {
      console.warn("[inbox] decision failed", error instanceof Error ? error.name : typeof error);
      setViews((current) => ({ ...current, [key]: { phase: "failed", option } }));
    }
  }, [client, onSettled, reduceMotion, requestIds]);

  const viewOf = useCallback((item: MergedInboxItem): DecisionView | undefined => views[`${item.computerId}/${item.id}`], [views]);
  return { decide, viewOf };
}
