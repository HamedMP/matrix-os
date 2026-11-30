"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FactoryRun, FactoryStageRun } from "@matrix-os/contracts/factory/client";
import type { ControlTowerClient } from "./client.js";
import { isRunEnded } from "./model.js";
import { useDebouncedSignal } from "./use-signal.js";

/** Board cards show workers for at most this many active runs; the rest show without a face. */
export const MAX_WORKER_LOOKUPS = 30;

export interface RunWorker {
  employeeId: string | null;
  /** The review round of the current or last review stage, when the run has reached review. */
  reviewRound: number | null;
}

export function runWorker(stages: readonly FactoryStageRun[]): RunWorker {
  const current = [...stages].reverse().find((stage) => stage.finishedAt === null) ?? stages.at(-1) ?? null;
  const reviews = stages.filter((stage) => stage.stageKind === "review");
  return { employeeId: current?.employeeId ?? null, reviewRound: reviews.length ? Math.max(...reviews.map((stage) => stage.attempt)) : null };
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

  const load = useCallback(async (runIds: readonly string[]) => {
    const entries = await Promise.all(runIds.map(async (runId) => {
      try {
        return [runId, runWorker((await client.getRun(runId)).stages)] as const;
      } catch (error: unknown) {
        console.warn("[control-tower] run worker unavailable:", error instanceof Error ? error.name : typeof error);
        return null;
      }
    }));
    if (!alive.current) return;
    setWorkers((current) => {
      const next: Record<string, RunWorker> = {};
      const wanted = new Set(key.split(","));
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
