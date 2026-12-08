import { useEffect, useState } from "react";
import type { FleetComputerUsage } from "@matrix-os/contracts/ai-usage";
import {
  createFleetUsageCache,
  loadFleetUsage,
  type FleetComputer,
  type UsageRange,
  type UsageSnapshot,
} from "../../ai-usage/fleet-usage.js";

/** Loads every computer once per range (and on Refresh); keeps the last answers while reloading. */
export function useFleetUsage(input: {
  computers: readonly FleetComputer[];
  load(computer: FleetComputer, signal: AbortSignal): Promise<UsageSnapshot>;
  range: UsageRange;
  timeZone: string;
}) {
  const [cache] = useState(() => ({ current: createFleetUsageCache() }));
  const [parts, setParts] = useState<FleetComputerUsage[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const { computers, load, range, timeZone } = input;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    loadFleetUsage({ computers, load, cache: cache.current, range, timeZone, signal: controller.signal })
      .then((next) => { if (!controller.signal.aborted) setParts(next); })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) console.warn("[ai-usage] fleet load failed", error instanceof Error ? error.name : typeof error);
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [cache, computers, load, range, timeZone, revision]);

  useEffect(() => {
    const current = cache.current;
    return () => current.clear();
  }, [cache]);

  return { parts, loading, refresh: () => setRevision((value) => value + 1) };
}
