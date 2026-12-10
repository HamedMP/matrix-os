import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState, useSyncExternalStore } from "react";
import {
  HITSTOP_MS,
  MAX_DECISION_VIEWS,
  connectionView,
  decisionRequest,
  decisionRequestKey,
  decisionScopeOf,
  decisionViewApplies,
  keepNewest,
  mergeInbox,
  studioTotals,
  summaryFailingSince,
  viewForResult,
  withDecisionView,
  type ApprovalOption,
  type ComputerInboxState,
  type ConnectionView,
  type DecisionScope,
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
  /** Computers that cannot be reached right now: approvals there wait (Reconnect to approve). */
  unreachable: string[];
  /** M2.12: false while the browser itself is offline; the screens keep the last known state. */
  online: boolean;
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
  const refetchFailed: Record<string, boolean> = {};
  reachable.forEach((computer, index) => {
    if (inboxes[index]?.isRefetchError === true) refetchFailed[computer.id] = true;
  });
  const online = useSyncExternalStore(subscribeOnline, readOnline, () => true);
  const unreachable = unreachableComputers({ computers, connection, refetchFailed, online });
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
    unreachable,
    online,
    loading: computersQuery.isPending,
    failed: computersQuery.isError,
    refresh,
  };
}

function newClientRequestId(): string {
  return globalThis.crypto.randomUUID();
}

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

function readOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

/**
 * Computers an answer cannot reach right now (Reconnect to approve): all of them
 * while the browser is offline (queries pause and keep their cache, so no error
 * shows), an unavailable one, one past its grace window, or one whose inbox
 * refresh failed while cached items still show.
 */
export function unreachableComputers(input: {
  computers: readonly Pick<StudioComputer, "id" | "availability">[];
  connection: Readonly<Record<string, ConnectionView>>;
  refetchFailed: Readonly<Record<string, boolean>>;
  online: boolean;
}): string[] {
  return input.computers
    .filter((computer) => {
      if (!input.online || computer.availability === "unavailable") return true;
      const view = input.connection[computer.id];
      return view === "offline" || view === "reconnecting" || input.refetchFailed[computer.id] === true;
    })
    .map((computer) => computer.id);
}

/** Approve/deny at once with a short hitstop, Undo until the agent resumes (MB-I4, D16). */
export function useWebDecide(computers: readonly StudioComputer[], onSettled: () => void) {
  const [views, setViews] = useState<Record<string, DecisionView>>({});
  // The item as it was when its decision applied: the refresh strips its approval or drops the row,
  // and Undo still needs both (D16, same as Native Mobile).
  const [decided, setDecided] = useState<Record<string, MergedInboxItem>>({});
  const [requestIds] = useState(() => new Map<string, string>());
  // The approval and revision each view answered: a reopened approval asks again (Codex run 3 P1-5).
  const [scopes] = useState(() => new Map<string, DecisionScope>());
  const find = (id: string) => computers.find((computer) => computer.id === id);

  const decide = async (item: MergedInboxItem, option: ApprovalOption) => {
    const key = `${item.computerId}/${item.id}`;
    const computer = find(item.computerId);
    const scope = decisionScopeOf(item);
    if (!computer || !item.approval || !scope) return;
    scopes.delete(key);
    if (scopes.size >= 512) scopes.delete(scopes.keys().next().value as string);
    scopes.set(key, scope);
    const requestKey = decisionRequestKey(key, scope);
    // Checked again at submit: the card may have rendered just before the browser went offline.
    if (!readOnline()) {
      setViews((current) => withDecisionView(current, key, { phase: "failed", option }));
      return;
    }
    setViews((current) => withDecisionView(current, key, { phase: "sending", option }));
    let requestId = requestIds.get(requestKey);
    if (!requestId) {
      if (requestIds.size >= 512) requestIds.clear();
      requestId = newClientRequestId();
      requestIds.set(requestKey, requestId);
    }
    const reduceMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    try {
      const [result] = await Promise.all([
        decideOnWeb(computer, item.approval.approvalId, decisionRequest(item, option, requestId, "phone browser")),
        reduceMotion ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, HITSTOP_MS)),
      ]);
      const view = viewForResult(option, result);
      setViews((current) => withDecisionView(current, key, view));
      // Kept while Undo is possible, and after a lost race so the detail still says what won once the
      // refresh drops the row (Codex run 4 P1-3, same as Native Mobile).
      if ((view.phase === "applied" && view.undo === "available") || view.phase === "elsewhere") {
        setDecided((current) => ({ ...keepNewest(current, MAX_DECISION_VIEWS - 1), [key]: item }));
      }
      // A changed request is a new question: the next tap is a new decision with its own id.
      if (view.phase === "changed") requestIds.delete(requestKey);
      onSettled();
    } catch (error: unknown) {
      console.warn("[web-mobile] decision failed", error instanceof Error ? error.name : typeof error);
      setViews((current) => withDecisionView(current, key, { phase: "failed", option }));
    }
  };

  const undo = async (item: MergedInboxItem) => {
    const key = `${item.computerId}/${item.id}`;
    const view = views[key];
    const computer = find(item.computerId);
    const approvalId = decided[key]?.approval?.approvalId ?? item.approval?.approvalId;
    if (!computer || !approvalId || view?.phase !== "applied" || !view.decisionId || !view.revision || view.undo !== "available") return "failed" as const;
    setViews((current) => ({ ...current, [key]: { ...view, undo: "undoing" } }));
    try {
      const result = await revokeOnWeb(computer, approvalId, { decisionId: view.decisionId, revision: view.revision, device: "phone browser" });
      if (result.outcome === "revoked") {
        const scope = scopes.get(key);
        requestIds.delete(scope ? decisionRequestKey(key, scope) : key);
        const drop = <T,>(record: Record<string, T>) => {
          const next = { ...record };
          delete next[key];
          return next;
        };
        setViews(drop);
        setDecided(drop);
        onSettled();
        return "revoked" as const;
      }
      setViews((current) => ({ ...current, [key]: { ...view, undo: "gone" } }));
      return "conflict" as const;
    } catch (error: unknown) {
      console.warn("[web-mobile] undo failed", error instanceof Error ? error.name : typeof error);
      setViews((current) => ({ ...current, [key]: { ...view, undo: "available" } }));
      return "failed" as const;
    }
  };

  return {
    decide,
    undo,
    viewOf: (item: MergedInboxItem): DecisionView | undefined => {
      const key = `${item.computerId}/${item.id}`;
      const view = views[key];
      return view && decisionViewApplies(view, scopes.get(key), item) ? view : undefined;
    },
    /** The item a decision applied to, while it can still be undone (the list may no longer have it). */
    decidedItem: (key: string): MergedInboxItem | undefined => decided[key],
  };
}
