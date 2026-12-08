import { useAuth } from "@clerk/clerk-expo";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useCallback } from "react";

import { useMobileClient } from "@/lib/client";
import {
  studioTotals,
  type StudioComputer,
  type StudioTotals,
  type SummaryState,
} from "@/lib/studio/model";

export const studioQueryKeys = {
  computers: (owner: string) => ["studio-computers", owner] as const,
  /**
   * The computer's address is part of the key: every self-hosted gateway is
   * "self:primary", and one must never show another's rows. Invalidating with
   * the first three parts still matches every address.
   */
  summary: (owner: string, computerId: string, baseUrl?: string): readonly string[] =>
    baseUrl === undefined ? ["studio-sessions", owner, computerId] : ["studio-sessions", owner, computerId, baseUrl],
};

const SUMMARY_REFRESH_MS = 5_000;
const COMPUTERS_REFRESH_MS = 30_000;

export interface StudioComputersState {
  computers: StudioComputer[];
  states: Record<string, SummaryState>;
  totals: StudioTotals;
  loading: boolean;
  failed: boolean;
  refresh: () => Promise<void>;
}

/** Every computer with its summary; each computer loads and fails on its own (MB-S1, MB-S2). */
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
  const states: Record<string, SummaryState> = {};
  computers.forEach((computer, index) => {
    const query = summaries[index];
    if (query?.data) states[computer.id] = { kind: "ok", summary: query.data };
    else if (query?.isError) states[computer.id] = { kind: "error" };
    else states[computer.id] = { kind: "loading" };
  });
  const refetchComputers = computersQuery.refetch;
  const refresh = useCallback(async () => {
    await refetchComputers();
    await Promise.all(summaries.map((query) => query.refetch()));
  }, [refetchComputers, summaries]);
  return {
    computers,
    states,
    // Every listed computer counts: one that cannot be reached is unknown, never absent (Greptile #4130).
    totals: studioTotals(computers.map((computer) => states[computer.id] ?? { kind: "loading" })),
    loading: computersQuery.isPending,
    failed: computersQuery.isError && computers.length === 0,
    refresh,
  };
}
