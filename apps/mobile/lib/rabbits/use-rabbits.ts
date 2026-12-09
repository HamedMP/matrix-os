import { useQueries } from "@tanstack/react-query";
import { useCallback } from "react";
import { sortRabbits, type RabbitRow } from "@matrix-os/contracts/mobile";

import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";
import type { StudioComputer } from "@/lib/studio/model";

export interface RabbitsState {
  rows: RabbitRow[];
  loading: boolean;
  /** Computers whose rabbits could not be read (shown by name, never as "no rabbits"). */
  unreachable: string[];
  /** Computers without the rabbits API (older bundle or flag off). */
  unsupported: string[];
  refresh: () => Promise<void>;
}

export const rabbitsQueryKey = (computerId: string) => ["rabbits", computerId] as const;

/** Rabbits from every reachable computer (MB-R1), each loading and failing on its own. */
export function useRabbits(computers: readonly StudioComputer[]): RabbitsState {
  const client = useMobileClient();
  const reachable = computers.filter((computer) => computer.availability === "available");
  const queries = useQueries({
    queries: reachable.map((computer) => ({
      queryKey: rabbitsQueryKey(computer.id),
      queryFn: () => client.computer(computer.id).rabbits.list(),
      refetchInterval: 15_000,
      retry: (failures: number, error: unknown) => !(error instanceof FeatureUnsupportedError) && failures < 1,
    })),
  });
  const rows: RabbitRow[] = [];
  const unreachable: string[] = [];
  const unsupported: string[] = [];
  reachable.forEach((computer, index) => {
    const query = queries[index];
    if (query?.data) rows.push(...query.data);
    else if (query?.error instanceof FeatureUnsupportedError) unsupported.push(computer.label);
    else if (query?.isError) unreachable.push(computer.label);
  });
  const refresh = useCallback(async () => {
    await Promise.all(queries.map((query) => query.refetch()));
  }, [queries]);
  return {
    rows: sortRabbits(rows),
    loading: queries.length > 0 && queries.every((query) => query.isPending),
    unreachable,
    unsupported,
    refresh,
  };
}
