"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FactoryEmployee, FactoryFileSummary, FactoryMetrics, FactoryRun } from "@matrix-os/contracts/factory/client";
import { controlTowerErrorText, type ControlTowerClient, type ControlTowerEvent, type FactoryStatus } from "./client.js";
import { useDebouncedSignal } from "./use-signal.js";

export interface ControlTowerData {
  status: FactoryStatus;
  runs: readonly FactoryRun[];
  employees: readonly FactoryEmployee[];
  factories: readonly FactoryFileSummary[];
  roles: readonly FactoryFileSummary[];
  metrics: FactoryMetrics | null;
}

export interface ControlTowerState {
  phase: "loading" | "ready" | "error";
  data: ControlTowerData | null;
  /** Fixed copy for the last failed action, or null. */
  notice: string | null;
  dismissNotice(): void;
  reload(): void;
  /** Runs a client action with the shared error handling; reloads on success. Resolves null on failure. */
  run<T>(action: () => Promise<T>): Promise<T | null>;
}

async function loadAll(client: ControlTowerClient, factoryId: string | null): Promise<ControlTowerData> {
  const status = await client.getStatus();
  if (!status.available) return { status, runs: [], employees: [], factories: [], roles: [], metrics: null };
  const owner = status.role === "owner";
  const [runs, employees, factories, roles, metrics] = await Promise.all([
    client.listRuns(factoryId ? { factoryId } : {}),
    client.listEmployees(),
    owner ? client.listFiles("factory") : Promise.resolve([]),
    owner ? client.listFiles("role") : Promise.resolve([]),
    client.getMetrics(factoryId ? { factoryId } : {}),
  ]);
  return { status, runs: runs.runs, employees, factories, roles, metrics };
}

/**
 * Loads everything the Control Tower overview shows and refetches on the
 * coordinator's change signals. Members never load factory or role files
 * (owner routes).
 */
export function useControlTower(client: ControlTowerClient, factoryId: string | null): ControlTowerState {
  const [phase, setPhase] = useState<ControlTowerState["phase"]>("loading");
  const [data, setData] = useState<ControlTowerData | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const current = (generation.current += 1);
    try {
      const next = await loadAll(client, factoryId);
      if (current !== generation.current) return;
      setData(next);
      setPhase("ready");
    } catch (error: unknown) {
      if (current !== generation.current) return;
      // A failed background refresh keeps what is shown; only the first load shows the error state.
      setPhase((previous) => previous === "ready" ? previous : "error");
      setNotice(controlTowerErrorText(error));
    }
  }, [client, factoryId]);

  useEffect(() => {
    void refresh();
    // Bumping the generation drops any response that lands after unmount or a factory switch.
    return () => { generation.current += 1; };
  }, [refresh, reloadKey]);

  // Message signals are the thread views' concern; the overview needs run, employee and file changes.
  useDebouncedSignal(client, true, (event: ControlTowerEvent) => event.type !== "message.created", () => void refresh());

  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | null> => {
    try {
      const result = await action();
      void refresh();
      return result;
    } catch (error: unknown) {
      setNotice(controlTowerErrorText(error));
      return null;
    }
  }, [refresh]);

  const dismissNotice = useCallback(() => setNotice(null), []);
  const reload = useCallback(() => {
    setPhase("loading");
    setReloadKey((key) => key + 1);
  }, []);

  return { phase, data, notice, dismissNotice, reload, run };
}
