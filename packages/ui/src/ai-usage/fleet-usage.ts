import {
  readUsageExport,
  summarizeUsage,
  usageDay,
  type FleetComputerUsage,
  type UsageSummary,
} from "@matrix-os/contracts/ai-usage";
import { MAX_FLEET_COMPUTERS } from "@matrix-os/contracts/ai-usage";
import { usageSelection } from "./usage-selection";

export type UsageSnapshot = ReturnType<typeof readUsageExport>;
export type UsageRange = "1" | "7" | "30" | "90";
export const USAGE_RANGES: ReadonlyArray<{ id: UsageRange; label: string }> = [
  { id: "1", label: "Today" }, { id: "7", label: "7d" }, { id: "30", label: "30d" }, { id: "90", label: "90d" },
];
/** Spec 2792 LC-16: each computer gets 5 s; a slower one shows its last answer as stale. */
export const FLEET_COMPUTER_TIMEOUT_MS = 5_000;
const CACHE_MAX = 64;

export interface FleetComputer { id: string; label: string }

/** One summary for a range: the computer's indexed report when it has one, else its events. */
export function summaryForRange(snapshot: UsageSnapshot, range: UsageRange, timeZone: string, now: Date): UsageSummary {
  const endDay = usageDay(now.toISOString(), timeZone);
  const days = Number(range);
  if (snapshot.history && !snapshot.events.length) {
    if (range === "1") {
      // An indexed computer keeps daily totals but no per-model detail for a single day.
      const week = usageSelection(snapshot.history, "", "7").report;
      const today = week?.summary.daily.find((day) => day.day === endDay);
      if (today) return { ...today, sessions: 0, activeDays: today.requests > 0 ? 1 : 0, daily: [today], models: [] };
      return summarizeUsage([], { timeZone, endDay, days });
    }
    const { report } = usageSelection(snapshot.history, "", range);
    if (report) return report.summary;
  }
  return summarizeUsage(snapshot.events, { timeZone, endDay, days });
}

/** Indexing still running, or folders that could not be read: zero is not a confirmed zero. */
export function historyIncomplete(snapshot: UsageSnapshot): boolean {
  const coverage = snapshot.history?.coverage;
  return Boolean(coverage && (coverage.indexing || coverage.failedRoots > 0));
}

/** Last good snapshot per computer, bounded (LRU of 64) so a stale share always has something to show. */
export function createFleetUsageCache() {
  const entries = new Map<string, { snapshot: UsageSnapshot; observedAt: string }>();
  return {
    get(id: string) {
      const hit = entries.get(id);
      if (hit) { entries.delete(id); entries.set(id, hit); }
      return hit;
    },
    set(id: string, value: { snapshot: UsageSnapshot; observedAt: string }) {
      entries.delete(id);
      entries.set(id, value);
      while (entries.size > CACHE_MAX) entries.delete(entries.keys().next().value!);
    },
    size: () => entries.size,
    clear: () => entries.clear(),
  };
}
export type FleetUsageCache = ReturnType<typeof createFleetUsageCache>;

/**
 * Reads every computer (at most 32) in parallel, each once, each with its own
 * 5 s deadline. A failure keeps the cached snapshot and marks it stale.
 */
export async function loadFleetUsage(input: {
  computers: readonly FleetComputer[];
  load(computer: FleetComputer, signal: AbortSignal): Promise<UsageSnapshot>;
  cache: FleetUsageCache;
  range: UsageRange;
  timeZone: string;
  now?: () => Date;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<FleetComputerUsage[]> {
  const now = input.now ?? (() => new Date());
  const computers = input.computers.slice(0, MAX_FLEET_COMPUTERS);
  const results = await Promise.allSettled(computers.map(async (computer) => {
    const signal = AbortSignal.any([
      ...(input.signal ? [input.signal] : []),
      AbortSignal.timeout(input.timeoutMs ?? FLEET_COMPUTER_TIMEOUT_MS),
    ]);
    const snapshot = await input.load(computer, signal);
    signal.throwIfAborted();
    return readUsageExport(snapshot);
  }));
  input.signal?.throwIfAborted();
  return computers.map((computer, index) => {
    const result = results[index]!;
    if (result.status === "fulfilled") {
      const observedAt = now().toISOString();
      input.cache.set(computer.id, { snapshot: result.value, observedAt });
      return {
        computerId: computer.id, label: computer.label, observedAt, stale: false,
        summary: summaryForRange(result.value, input.range, input.timeZone, now()),
        incomplete: historyIncomplete(result.value),
      };
    }
    console.warn("[ai-usage] computer usage unavailable", result.reason instanceof Error ? result.reason.name : typeof result.reason);
    const cached = input.cache.get(computer.id);
    return {
      computerId: computer.id, label: computer.label, stale: true,
      observedAt: cached?.observedAt ?? null,
      summary: cached ? summaryForRange(cached.snapshot, input.range, input.timeZone, now()) : null,
      incomplete: cached ? historyIncomplete(cached.snapshot) : false,
    };
  });
}
