import { useEffect, useState } from "react";
import type { FleetComputerUsage } from "@matrix-os/contracts/ai-usage";
import {
  createFleetUsageCache,
  loadFleetUsage,
  type FleetComputer,
  type UsageRange,
  type UsageSnapshot,
} from "../../ai-usage/fleet-usage.js";

/**
 * Loads every computer once per range (and on Refresh). Answers are keyed by
 * the range they were loaded for: a Refresh keeps showing the same range's
 * last answers, but a range switch shows loading until that range arrives.
 */
export function useFleetUsage(input: {
  computers: readonly FleetComputer[];
  load(computer: FleetComputer, signal: AbortSignal): Promise<UsageSnapshot>;
  range: UsageRange;
  timeZone: string;
}) {
  const [cache] = useState(() => ({ current: createFleetUsageCache() }));
  const [loaded, setLoaded] = useState<{ range: UsageRange; parts: FleetComputerUsage[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const { computers, load, range, timeZone } = input;
  const parts = loaded?.range === range ? loaded.parts : null;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    loadFleetUsage({ computers, load, cache: cache.current, range, timeZone, signal: controller.signal })
      .then((next) => { if (!controller.signal.aborted) setLoaded({ range, parts: next }); })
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
