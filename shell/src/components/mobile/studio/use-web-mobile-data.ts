import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import {
  HITSTOP_MS,
  connectionView,
  decisionRequest,
  mergeInbox,
  studioTotals,
  summaryFailingSince,
  viewForResult,
  type ApprovalOption,
  type ComputerInboxState,
  type ConnectionView,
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
  /** Grace-windowed connection per computer (connected, reconnecting, offline). */
  connection: Record<string, ConnectionView>;
  /** When each computer's summary last answered. */
  updatedAt: Record<string, number>;
  loading: boolean;
  failed: boolean;
  refresh: () => Promise<void>;
}

const SUMMARY_REFRESH_MS = 5_000;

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
      refetchInterval: SUMMARY_REFRESH_MS,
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
      ? { kind: "ok", items: inbox.data.items, asOf: inbox.data.asOf, complete: inbox.data.nextCursor === null }
      : inbox?.error instanceof WebFeatureUnsupportedError ? { kind: "unsupported" } : inbox?.isError ? { kind: "error" } : { kind: "loading" };
  });
  // A summary that stops answering keeps its rows but shows Reconnecting, then Offline, with its age.
  const connection: Record<string, ConnectionView> = {};
  const updatedAt: Record<string, number> = {};
  reachable.forEach((computer, index) => {
    const summary = summaries[index];
    if (!summary) return;
    if (summary.dataUpdatedAt > 0) updatedAt[computer.id] = summary.dataUpdatedAt;
    connection[computer.id] = connectionView({ failingSince: summaryFailingSince(summary, SUMMARY_REFRESH_MS) }, now);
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
    // Every computer takes part, so one that was never checked keeps "All caught up" away.
    inbox: mergeInbox(computers.map((computer) => ({ id: computer.id, label: computer.label })), inboxStates, now),
    connection,
    updatedAt,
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
