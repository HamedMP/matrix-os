import { useAuth } from "@clerk/clerk-expo";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useCallback } from "react";

import { useConnectionViews, useForegroundedAt, type ConnectionView } from "@/lib/studio/connection-grace";

import { useMobileClient } from "@/lib/client";
import {
  studioTotals,
  type StudioComputer,
  type StudioTotals,
  type SummaryState,
} from "@/lib/studio/model";

import { studioQueryKeys } from "@/lib/studio/cache-keys";

export { studioQueryKeys };

const SUMMARY_REFRESH_MS = 5_000;
const COMPUTERS_REFRESH_MS = 30_000;

export interface StudioComputersState {
  computers: StudioComputer[];
  states: Record<string, SummaryState>;
  /** Per computer, after the 800 ms / 5 s grace windows (MB-S4). Missing means connected. */
  connection?: Record<string, ConnectionView>;
  totals: StudioTotals;
  loading: boolean;
  failed: boolean;
  refresh: () => Promise<void>;
}

/** Every computer with its summary; each computer loads and fails on its own (MB-S1, MB-S2). */
/**
 * When a computer's summary started failing: one interval after its last
 * success, or, if it never answered, at its first failed refresh (each failed
 * cycle is one interval). Inventory refreshes never restart it.
 */
export function summaryFailingSince(
  query: { isError: boolean; dataUpdatedAt: number; errorUpdatedAt: number; errorUpdateCount: number },
  intervalMs: number,
): number | null {
  if (!query.isError) return null;
  if (query.dataUpdatedAt > 0) return query.dataUpdatedAt + intervalMs;
  return query.errorUpdatedAt - Math.max(0, query.errorUpdateCount - 1) * intervalMs;
}

export function useStudioComputers(): StudioComputersState {
  const client = useMobileClient();
  const { userId } = useAuth();
  const owner = userId ?? "self-hosted";
  const computersQuery = useQuery({
    queryKey: studioQueryKeys.computers(owner),
    queryFn: () => client.computers.list(),
    refetchInterval: COMPUTERS_REFRESH_MS,
  });
  const computers = computersQuery.data ?? [];
  const summaries = useQueries({
    queries: computers.map((computer) => ({
      queryKey: studioQueryKeys.summary(owner, computer.id, computer.baseUrl),
      queryFn: () => client.computer(computer.id).studio.computerSummary(),
      enabled: computer.availability === "available",
      refetchInterval: SUMMARY_REFRESH_MS,
      retry: 1,
    })),
  });
  // Rows keep their last state while a computer misses refreshes; the grace
  // windows decide when that shows as Reconnecting and then Offline.
  const states: Record<string, SummaryState> = {};
  computers.forEach((computer, index) => {
    const query = summaries[index];
    if (query?.data) states[computer.id] = { kind: "ok", summary: query.data };
    else if (query?.isError) states[computer.id] = { kind: "error" };
    else states[computer.id] = { kind: "loading" };
  });
  // A failure streak starts at the first refresh that was due and did not
  // land: one interval after the last success, or when the computer was listed.
  const failingSince: Record<string, number | null> = {};
  computers.forEach((computer, index) => {
    const query = summaries[index];
    failingSince[computer.id] = query ? summaryFailingSince(query, SUMMARY_REFRESH_MS) : null;
  });
  const connection = useConnectionViews(failingSince, useForegroundedAt());
  const refetchComputers = computersQuery.refetch;
  const refresh = useCallback(async () => {
    await refetchComputers();
    await Promise.all(summaries.map((query) => query.refetch()));
  }, [refetchComputers, summaries]);
  return {
    computers,
    states,
    connection,
    // Every listed computer counts: one that cannot be reached is unknown, never absent (Greptile #4130).
    totals: studioTotals(computers.map((computer) => states[computer.id] ?? { kind: "loading" })),
    loading: computersQuery.isPending,
    failed: computersQuery.isError && computers.length === 0,
    refresh,
  };
}
