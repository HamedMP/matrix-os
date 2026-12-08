import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import {
  HITSTOP_MS,
  decisionRequest,
  mergeInbox,
  studioTotals,
  viewForResult,
  type ApprovalOption,
  type ComputerInboxState,
  type DecisionView,
  type MergedInbox,
  type MergedInboxItem,
  type StudioComputer,
  type StudioTotals,
  type SummaryState,
} from "@matrix-os/contracts/mobile";

import { getGatewayUrl } from "@/lib/gateway";
import {
  WebFeatureUnsupportedError,
  decideOnWeb,
  listWebComputers,
  readComputerSummary,
  readInbox,
  revokeOnWeb,
} from "./web-mobile-data";

export interface WebMobileData {
  computers: StudioComputer[];
  thisComputerOnly: boolean;
  states: Record<string, SummaryState>;
  totals: StudioTotals;
  inbox: MergedInbox;
  loading: boolean;
  failed: boolean;
  refresh: () => Promise<void>;
}

/** The same per-computer reads as Native Mobile (spec 2794 MB-S1, MB-I1), each computer on its own. */
export function useWebMobileData(now: number): WebMobileData {
  const computersQuery = useQuery({
    queryKey: ["web-mobile-computers"],
    queryFn: () => listWebComputers(window.location.origin, getGatewayUrl()),
    refetchInterval: 30_000,
  });
  const computers = computersQuery.data?.computers ?? [];
  const reachable = computers.filter((computer) => computer.availability !== "unavailable");
  const summaries = useQueries({
    queries: reachable.map((computer) => ({
      queryKey: ["web-mobile-summary", computer.id],
      queryFn: () => readComputerSummary(computer),
      refetchInterval: 5_000,
      retry: 1,
    })),
  });
  const inboxes = useQueries({
    queries: reachable.map((computer) => ({
      queryKey: ["web-mobile-inbox", computer.id],
      queryFn: async () => ({ ...(await readInbox(computer)), asOf: Date.now() }),
      refetchInterval: 10_000,
      retry: (failures: number, error: unknown) => !(error instanceof WebFeatureUnsupportedError) && failures < 1,
    })),
  });
  const states: Record<string, SummaryState> = {};
  const inboxStates: Record<string, ComputerInboxState> = {};
  reachable.forEach((computer, index) => {
    const summary = summaries[index];
    states[computer.id] = summary?.data ? { kind: "ok", summary: summary.data } : summary?.isError ? { kind: "error" } : { kind: "loading" };
    const inbox = inboxes[index];
    inboxStates[computer.id] = inbox?.data
      ? { kind: "ok", items: inbox.data.items, asOf: inbox.data.asOf }
      : inbox?.error instanceof WebFeatureUnsupportedError ? { kind: "unsupported" } : inbox?.isError ? { kind: "error" } : { kind: "loading" };
  });
  const queryClient = useQueryClient();
  const refresh = useCallback(async () => {
    await Promise.all(["web-mobile-computers", "web-mobile-summary", "web-mobile-inbox"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
  }, [queryClient]);
  return {
    computers,
    thisComputerOnly: computersQuery.data?.thisComputerOnly ?? false,
    states,
    totals: studioTotals(reachable.map((computer) => states[computer.id] ?? { kind: "loading" })),
    inbox: mergeInbox(reachable.map((computer) => ({ id: computer.id, label: computer.label })), inboxStates, now),
    loading: computersQuery.isPending,
    failed: computersQuery.isError,
    refresh,
  };
}

function newClientRequestId(): string {
  return globalThis.crypto.randomUUID();
}

/** Approve/deny at once with a short hitstop, Undo until the agent resumes (MB-I4, D16). */
export function useWebDecide(computers: readonly StudioComputer[], onSettled: () => void) {
  const [views, setViews] = useState<Record<string, DecisionView>>({});
  const [requestIds] = useState(() => new Map<string, string>());
  const find = (id: string) => computers.find((computer) => computer.id === id);

  const decide = async (item: MergedInboxItem, option: ApprovalOption) => {
    const key = `${item.computerId}/${item.id}`;
    const computer = find(item.computerId);
    if (!computer || !item.approval) return;
    setViews((current) => ({ ...current, [key]: { phase: "sending", option } }));
    let requestId = requestIds.get(key);
    if (!requestId) {
      if (requestIds.size >= 512) requestIds.clear();
      requestId = newClientRequestId();
      requestIds.set(key, requestId);
    }
    const reduceMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    try {
      const [result] = await Promise.all([
        decideOnWeb(computer, item.approval.approvalId, decisionRequest(item, option, requestId, "phone browser")),
        reduceMotion ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, HITSTOP_MS)),
      ]);
      setViews((current) => ({ ...current, [key]: viewForResult(option, result) }));
      onSettled();
    } catch (error: unknown) {
      console.warn("[web-mobile] decision failed", error instanceof Error ? error.name : typeof error);
      setViews((current) => ({ ...current, [key]: { phase: "failed", option } }));
    }
  };

  const undo = async (item: MergedInboxItem) => {
    const key = `${item.computerId}/${item.id}`;
    const view = views[key];
    const computer = find(item.computerId);
    if (!computer || !item.approval || view?.phase !== "applied" || !view.decisionId || !view.revision || view.undo !== "available") return;
    setViews((current) => ({ ...current, [key]: { ...view, undo: "undoing" } }));
    try {
      const result = await revokeOnWeb(computer, item.approval.approvalId, { decisionId: view.decisionId, revision: view.revision, device: "phone browser" });
      if (result.outcome === "revoked") {
        requestIds.delete(key);
        setViews((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
        onSettled();
      } else {
        setViews((current) => ({ ...current, [key]: { ...view, undo: "gone" } }));
      }
    } catch (error: unknown) {
      console.warn("[web-mobile] undo failed", error instanceof Error ? error.name : typeof error);
      setViews((current) => ({ ...current, [key]: { ...view, undo: "available" } }));
    }
  };

  return { decide, undo, viewOf: (item: MergedInboxItem) => views[`${item.computerId}/${item.id}`] };
}
