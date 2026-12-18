"use client";

/**
 * The owner's forks in the host (spec 2797 → rung 4): "Fork this block", "Use
 * my fork everywhere", "Reset to Matrix default" and the merge offer when
 * Matrix updates the original. Every outcome shows in the composer's status
 * after the gateway confirms; a switch or a reset can be undone from there
 * until the next turn. The list lives under the owner-blocks query, so a
 * `blocks.changed` frame refreshes it too.
 */
import { useMemo, useState } from "react";
import { useStore } from "zustand";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { BUILT_IN_MANIFESTS } from "@matrix-os/blocks/manifests";
import { builtInLabel, type ForkChange, type ForkInfo } from "@matrix-os/contracts/blackboard";
import type { ComposeClient } from "../compose/client";
import { logFailure } from "../compose/messages";
import type { ViewDocument } from "../host/document";
import { ownerBlocksKey } from "../host/useOwnerBlocks";
import { forkBlock, keepFork, loadForks, mergeFork, switchFork, undoSwitch, type ForkOutcome } from "./forks";

const LABELS = new Map(BUILT_IN_MANIFESTS.map((manifest) => [manifest.type, manifest.a11y.label]));
/** Built-ins that can be forked: an owner-made block draws no children. */
const FORKABLE = new Set(BUILT_IN_MANIFESTS.filter((manifest) => (manifest.children?.max ?? 0) === 0).map((manifest) => manifest.type));

export const forkListKey = (gatewayUrl: string) => [...ownerBlocksKey(gatewayUrl), "forks"] as const;

/** The menu's name for a built-in, such as "Table". */
export function forkLabel(builtIn: string): string {
  return LABELS.get(builtIn) ?? builtInLabel(builtIn);
}

export function isForkable(type: string): boolean {
  return FORKABLE.has(type);
}

export interface ForkControl {
  forks: readonly ForkInfo[];
  /** A fork request is running: the menu's fork entries wait. */
  pending: boolean;
  fork(builtIn: string): void;
  use(fork: ForkInfo): void;
  reset(fork: ForkInfo): void;
  merge(fork: ForkInfo): void;
  keep(fork: ForkInfo): void;
  /** Undoes the last switch or reset while its outcome is on screen. */
  undo: (() => void) | undefined;
}

interface PerformDeps {
  compose: ComposeClient;
  queryClient: QueryClient;
  gatewayUrl: string;
  setPending(pending: boolean): void;
}

/** Runs one fork request; the composer shows its outcome only after the gateway answers. */
async function perform<T>(deps: PerformDeps, request: () => Promise<ForkOutcome<T>>, done: (value: T) => string, after?: (value: T) => Promise<void>): Promise<void> {
  deps.setPending(true);
  try {
    const outcome = await request();
    if (!outcome.ok) {
      deps.compose.settle({ kind: "error", message: outcome.message });
      return;
    }
    await deps.queryClient.invalidateQueries({ queryKey: ownerBlocksKey(deps.gatewayUrl) });
    await after?.(outcome.value);
    deps.compose.settle({ kind: "done", note: done(outcome.value) });
  } finally {
    deps.setPending(false);
  }
}

export function useForks(gatewayUrl: string, compose: ComposeClient, doc: ViewDocument): ForkControl {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: forkListKey(gatewayUrl),
    queryFn: () => loadForks(gatewayUrl).catch((error: unknown) => {
      logFailure("forks load", error);
      throw error;
    }),
  });
  const [pending, setPending] = useState(false);
  const [last, setLast] = useState<{ changes: ForkChange[]; note: string } | null>(null);
  const phase = useStore(compose.store, (state) => state.phase);

  const run = <T,>(request: () => Promise<ForkOutcome<T>>, done: (value: T) => string, after?: (value: T) => Promise<void>) =>
    perform({ compose, queryClient, gatewayUrl, setPending }, request, done, after);

  async function redraw(changes: ForkChange[]): Promise<void> {
    if (changes.some((change) => change.viewId === doc.store.getState().viewId)) await doc.refresh();
  }

  function switched(fork: ForkInfo, action: "use" | "reset") {
    const label = forkLabel(fork.forkedFrom.type);
    const note = action === "use" ? `Using your ${label} everywhere` : `${label} is back to the Matrix default`;
    void run(() => switchFork(gatewayUrl, fork.type, action), () => note, async (changes) => {
      setLast(changes.length > 0 ? { changes, note } : null);
      await redraw(changes);
    });
  }

  const forks = useMemo(() => query.data ?? [], [query.data]);
  const showing = last !== null && phase.kind === "done" && phase.note === last.note;
  return {
    forks,
    pending,
    fork: (builtIn) => void run(() => forkBlock(gatewayUrl, builtIn), () => `Forked ${forkLabel(builtIn)}. Change it with Matrix, then use it everywhere.`),
    use: (fork) => switched(fork, "use"),
    reset: (fork) => switched(fork, "reset"),
    merge: (fork) => void run(() => mergeFork(gatewayUrl, fork.type), (kept) =>
      kept.length > 0 ? `Merged Matrix's update. Your changes to ${kept.join(", ")} stayed.` : "Merged Matrix's update"),
    keep: (fork) => {
      if (fork.offer) void run(() => keepFork(gatewayUrl, fork.type, fork.offer!.to), () => "Kept your version");
    },
    undo: showing ? () => {
      const changes = last.changes;
      setLast(null);
      void run(() => undoSwitch(gatewayUrl, changes), () => "Undone", redraw);
    } : undefined,
  };
}
