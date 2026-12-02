"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FactoryRun, FactoryStageRun } from "@matrix-os/contracts/factory/client";
import type { ControlTowerClient } from "./client.js";
import { isRunEnded } from "./model.js";
import { useDebouncedSignal } from "./use-signal.js";

/** Board cards show workers for at most this many active runs; the rest show without a face. */
export const MAX_WORKER_LOOKUPS = 30;

export interface RunWorker {
  /** The employee on the run's active stage; null while the run waits (CI, merge) with no stage active. */
  employeeId: string | null;
  /** The review round of the current or last review in the current cycle, when the run has reached review. */
  reviewRound: number | null;
}

function isActiveStage(stage: FactoryStageRun): boolean {
  return stage.finishedAt === null && stage.status !== "failed" && stage.status !== "cancelled" && stage.status !== "finished";
}

/**
 * Rounds follow the coordinator: they count finished review records since the latest primary
 * implement (fix stages run under the review stage's id), plus the review running now. A failure
 * retry is not a new round. `stages` is in creation order.
 */
function reviewRoundOf(stages: readonly FactoryStageRun[]): number | null {
  const primary = stages.filter((stage) => stage.kind === "stage");
  const reviewIds = new Set(primary.filter((stage) => stage.stageKind === "review").map((stage) => stage.stageId));
  if (reviewIds.size === 0) return null;
  let cycleStart = -1;
  primary.forEach((stage, index) => { if (stage.stageKind === "implement" && !reviewIds.has(stage.stageId)) cycleStart = index; });
  const reviews = primary.slice(cycleStart + 1).filter((stage) => stage.stageKind === "review");
  const round = reviews.filter((stage) => stage.status === "finished").length + (reviews.some(isActiveStage) ? 1 : 0);
  return round > 0 ? round : null;
}

export function runWorker(stages: readonly FactoryStageRun[]): RunWorker {
  const current = stages.findLast(isActiveStage) ?? null;
  return { employeeId: current?.employeeId ?? null, reviewRound: reviewRoundOf(stages) };
}

/**
 * Who is working each active run, from its run detail. Refetched for a run on
 * its run and stage signals; ended runs are not looked up.
 */
export function useRunWorkers(client: ControlTowerClient, runs: readonly FactoryRun[]): Readonly<Record<string, RunWorker>> {
  const [workers, setWorkers] = useState<Readonly<Record<string, RunWorker>>>({});
  const alive = useRef(true);
  const ids = runs.filter((run) => !isRunEnded(run)).slice(0, MAX_WORKER_LOOKUPS).map((run) => run.id);
  const key = ids.join(",");

  // Latest request per run: an older response that settles after a newer one is dropped.
  // Pruned to the tracked ids on every load, so it holds at most MAX_WORKER_LOOKUPS entries.
  const requests = useRef(new Map<string, number>());

  const load = useCallback(async (runIds: readonly string[]) => {
    const wanted = new Set(key.split(","));
    for (const runId of requests.current.keys()) if (!wanted.has(runId)) requests.current.delete(runId);
    const entries = await Promise.all(runIds.map(async (runId) => {
      const request = (requests.current.get(runId) ?? 0) + 1;
      requests.current.set(runId, request);
      try {
        const worker = runWorker((await client.getRun(runId)).stages);
        return requests.current.get(runId) === request ? [runId, worker] as const : null;
      } catch (error: unknown) {
        console.warn("[control-tower] run worker unavailable:", error instanceof Error ? error.name : typeof error);
        return null;
      }
    }));
    if (!alive.current) return;
    setWorkers((current) => {
      const next: Record<string, RunWorker> = {};
      for (const [runId, worker] of Object.entries(current)) if (wanted.has(runId)) next[runId] = worker;
      for (const entry of entries) if (entry) next[entry[0]] = entry[1];
      return next;
    });
  }, [client, key]);

  useEffect(() => {
    alive.current = true;
    void load(key ? key.split(",") : []);
    return () => { alive.current = false; };
  }, [load, key]);

  // The debounce delivers only the last event of a burst, so every changed run is collected here
  // and reloaded together. Bounded by the tracked ids (at most MAX_WORKER_LOOKUPS).
  const changed = useRef(new Set<string>());
  useDebouncedSignal(client, key !== "",
    (event) => {
      const tracked = key.split(",");
      if (event.type === "resync") {
        for (const runId of tracked) changed.current.add(runId);
        return true;
      }
      if ((event.type === "stage.updated" || event.type === "run.updated") && event.runId !== null && tracked.includes(event.runId)) {
        changed.current.add(event.runId);
        return true;
      }
      return false;
    },
    () => {
      const runIds = [...changed.current];
      changed.current.clear();
      void load(runIds);
    });
  return workers;
}
