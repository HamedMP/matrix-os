import { useAuth } from "@clerk/clerk-expo";
import { useQueries } from "@tanstack/react-query";
import { useCallback } from "react";

import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";
import { mergeInbox, type ComputerInboxState, type MergedInbox } from "@/lib/inbox/model";
import type { StudioComputer } from "@/lib/studio/model";
import type { StudioComputersState } from "@/lib/studio/use-studio-computers";

/** Keyed by the computer's address too: every self-hosted gateway is "self:primary", and one must never show another's items. */
export const inboxQueryKey = (owner: string, computer: Pick<StudioComputer, "id" | "baseUrl">) => ["agents-inbox", owner, computer.id, computer.baseUrl] as const;
const INBOX_REFRESH_MS = 10_000;

export interface InboxState {
  merged: MergedInbox;
  states: Record<string, ComputerInboxState>;
  loading: boolean;
  inventoryFailed: boolean;
  /** Computers whose last Inbox read failed, even when earlier items are still shown. */
  failing?: readonly string[];
  refresh: () => Promise<void>;
}

/** The inbox of every reachable computer, each loading and failing on its own (INB-5, MB-I1). */
export function useInbox(studio: StudioComputersState, now: number): InboxState {
  const { computers, refresh: refreshComputers } = studio;
  const client = useMobileClient();
  const { userId } = useAuth();
  const owner = userId ?? "self-hosted";
  const reachable = computers.filter((computer) => computer.availability !== "unavailable");
  const queries = useQueries({
    queries: reachable.map((computer) => ({
      queryKey: inboxQueryKey(owner, computer),
      queryFn: async () => ({ ...(await client.computer(computer.id).agents.inbox.list()), asOf: Date.now() }),
      refetchInterval: INBOX_REFRESH_MS,
      retry: (failures: number, error: unknown) => !(error instanceof FeatureUnsupportedError) && failures < 1,
    })),
  });
  const states: Record<string, ComputerInboxState> = {};
  // A refresh that failed leaves the last items on screen, but the computer did not answer.
  const failing: string[] = [];
  reachable.forEach((computer, index) => {
    const query = queries[index];
    if (query?.isError) failing.push(computer.id);
    if (query?.data) states[computer.id] = { kind: "ok", items: query.data.items, asOf: query.data.asOf, complete: query.data.nextCursor === null };
    else if (query?.error instanceof FeatureUnsupportedError) states[computer.id] = { kind: "unsupported" };
    else if (query?.isError) states[computer.id] = { kind: "error" };
    else states[computer.id] = { kind: "loading" };
  });
  const refresh = useCallback(async () => {
    await Promise.all([refreshComputers(), ...queries.map((query) => query.refetch())]);
  }, [queries, refreshComputers]);
  return {
    // A cut computer list never reads as All caught up (Greptile #4134).
    merged: mergeInbox(computers.map((c) => ({ id: c.id, label: c.label })), states, now, { listIncomplete: client.computers.incomplete?.() ?? false }),
    states,
    loading: studio.loading || (queries.length > 0 && queries.every((query) => query.isPending)),
    inventoryFailed: studio.failed,
    failing,
    refresh,
  };
}
