import {
  readUsageExport,
  summarizeUsage,
  usageDay,
  type FleetComputerUsage,
  type UsageAgent,
  type UsageSummary,
} from "@matrix-os/contracts/ai-usage";
import { MAX_FLEET_COMPUTERS } from "@matrix-os/contracts/ai-usage";

export type UsageSnapshot = ReturnType<typeof readUsageExport>;
export type UsageRange = "1" | "7" | "30" | "90";
export const USAGE_RANGES: ReadonlyArray<{ id: UsageRange; label: string }> = [
  { id: "1", label: "Today" }, { id: "7", label: "7d" }, { id: "30", label: "30d" }, { id: "90", label: "90d" },
];
/** Spec 2792 LC-16: each computer gets 5 s; a slower one shows its last answer as stale. */
export const FLEET_COMPUTER_TIMEOUT_MS = 5_000;
const CACHE_MAX = 64;

export interface FleetComputer { id: string; label: string }

export interface RangeUsage {
  summary: UsageSummary;
  /** Day buckets follow this zone (an indexed report's own zone). */
  dayTimeZone?: string;
  sessionsUnknown?: boolean;
  agentTotals?: FleetComputerUsage["agentTotals"];
  modelsUnknown?: boolean;
  /** The computer has no report covering this range; the summary is empty, not a confirmed zero. */
  rangeUnavailable?: boolean;
  /** Last report day in its own zone when the current window is missing. */
  staleReportDay?: string;
}

type DailyRow = UsageSummary["daily"][number];

/** Totals for the last `days` days ending `endDay`, from a longer report's daily rows (sessions are not derivable). */
function summaryFromDaily(daily: readonly DailyRow[], endDay: string, days: number, timeZone: string): UsageSummary {
  const empty = summarizeUsage([], { timeZone, endDay, days });
  const keys = new Set(empty.daily.map((row) => row.day));
  const rows = daily.filter((row) => keys.has(row.day));
  const priced = rows.filter((row) => row.estimatedUsd !== null);
  const cacheWrite = rows.reduce<number | undefined>((sum, row) =>
    sum === undefined || row.cacheWrite === undefined ? undefined : sum + row.cacheWrite, 0);
  return {
    ...empty,
    tokens: rows.reduce((sum, row) => sum + row.tokens, 0),
    input: rows.reduce((sum, row) => sum + row.input, 0),
    cachedInput: rows.reduce((sum, row) => sum + row.cachedInput, 0),
    cacheWrite,
    output: rows.reduce((sum, row) => sum + row.output, 0),
    requests: rows.reduce((sum, row) => sum + row.requests, 0),
    estimatedUsd: priced.length ? priced.reduce((sum, row) => sum + (row.estimatedUsd ?? 0), 0) : null,
    unpriced: rows.reduce((sum, row) => sum + row.unpriced, 0),
    activeDays: rows.filter((row) => row.requests > 0).length,
    daily: empty.daily.map((row) => rows.find((candidate) => candidate.day === row.day) ?? row),
  };
}

/**
 * One summary for a range: the computer's indexed report when it has one,
 * else its events. An indexed report's days are built in its own zone, so
 * "today" is that zone's today, and the caller is told which zone it is.
 */
export function rangeUsage(snapshot: UsageSnapshot, range: UsageRange, timeZone: string, now: Date): RangeUsage {
  const days = Number(range);
  if (snapshot.history && !snapshot.events.length) {
    const reportZone = snapshot.history.timeZone ?? "UTC";
    const endDay = usageDay(now.toISOString(), reportZone);
    const reports = snapshot.history.reports;
    const combined = reports.filter((report) => report.agent === "");
    const current = combined.filter((report) => report.endDay === endDay);
    const unavailable = (): RangeUsage => {
      const lastReportDay = combined.reduce((latest, report) => report.endDay > latest ? report.endDay : latest, "");
      return {
        summary: summarizeUsage([], { timeZone: reportZone, endDay, days }),
        dayTimeZone: reportZone,
        rangeUnavailable: true,
        staleReportDay: lastReportDay && lastReportDay < endDay ? lastReportDay : undefined,
      };
    };
    if (range === "1") {
      // An indexed computer keeps daily totals but no per-model or session detail for a single day.
      const today = current.map((report) => report.summary.daily.find((day) => day.day === endDay)).find(Boolean);
      if (!today) return unavailable();
      const summary = { ...today, sessions: 0, activeDays: today.requests > 0 ? 1 : 0, daily: [today], models: [] };
      // Rolling reports overlap. Use today's bucket once per harness.
      const byAgent = new Map<UsageAgent, DailyRow>();
      for (const report of reports) {
        if (!report.agent || report.endDay !== endDay || byAgent.has(report.agent)) continue;
        const bucket = report.summary.daily.find((day) => day.day === endDay);
        if (bucket) byAgent.set(report.agent, bucket);
      }
      const agentTotals = [...byAgent].flatMap(([agent, bucket]) => bucket.requests > 0 ? [{ ...bucket, agent }] : []);
      return { summary, dayTimeZone: reportZone, sessionsUnknown: today.requests > 0, modelsUnknown: today.requests > 0, agentTotals };
    }
    // Only an exact report, or one long enough to derive the window from its daily rows; never all-time for 30d.
    const exact = current.find((report) => report.id === range);
    if (exact) return { summary: exact.summary, dayTimeZone: reportZone };
    const longer = current
      .filter((report) => report.days >= days && report.summary.daily.some((row) => row.day === endDay))
      .sort((a, b) => a.days - b.days)[0];
    if (longer) {
      const summary = summaryFromDaily(longer.summary.daily, endDay, days, reportZone);
      return { summary, dayTimeZone: reportZone, ...(summary.requests > 0 ? { sessionsUnknown: true, modelsUnknown: true } : {}) };
    }
    return unavailable();
  }
  return { summary: summarizeUsage(snapshot.events, { timeZone, endDay: usageDay(now.toISOString(), timeZone), days }) };
}

export function summaryForRange(snapshot: UsageSnapshot, range: UsageRange, timeZone: string, now: Date): UsageSummary {
  return rangeUsage(snapshot, range, timeZone, now).summary;
}

function rangeFields(snapshot: UsageSnapshot, range: UsageRange, timeZone: string, now: Date) {
  const result = rangeUsage(snapshot, range, timeZone, now);
  return {
    summary: result.summary,
    ...(result.dayTimeZone ? { dayTimeZone: result.dayTimeZone } : {}),
    ...(result.sessionsUnknown ? { sessionsUnknown: true } : {}),
    ...(result.modelsUnknown ? { modelsUnknown: true } : {}),
    ...(result.agentTotals ? { agentTotals: result.agentTotals } : {}),
    ...(result.rangeUnavailable ? { rangeUnavailable: true } : {}),
    ...(result.staleReportDay ? { stale: true, observedAt: result.staleReportDay } : {}),
  };
}

/** Honesty notes for the shown computers: sessions a report cannot count, and day buckets in another zone. */
export function usageNotes(parts: readonly FleetComputerUsage[], computer: string | null, timeZone: string) {
  const shown = parts.filter((part) => part.summary && (computer === null || part.computerId === computer));
  const zones = [...new Set(shown.map((part) => part.dayTimeZone).filter((zone): zone is string => Boolean(zone) && zone !== timeZone))];
  const where = zones.length === 1 && shown.length === 1 ? "this computer" : "some computers";
  const unavailable = shown.filter((part) => part.rangeUnavailable).map((part) => part.label);
  return {
    sessionsUnknown: shown.some((part) => part.sessionsUnknown),
    modelsUnknown: shown.some((part) => part.modelsUnknown),
    dayZoneNote: zones.length ? `Days follow ${zones.join(", ")} time on ${where}.` : null,
    rangeNote: unavailable.length ? `This range isn't available for ${unavailable.join(", ")} yet, so it's left out.` : null,
  };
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
    // The deadline holds even if a loader ignores the signal (a slow Mac sync, say).
    const deadline = new Promise<never>((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    const snapshot = await Promise.race([input.load(computer, signal), deadline]);
    signal.throwIfAborted();
    return readUsageExport(snapshot);
  }));
  input.signal?.throwIfAborted();
  const loadedAt = now();
  return computers.map((computer, index) => {
    const result = results[index]!;
    if (result.status === "fulfilled") {
      const observedAt = loadedAt.toISOString();
      input.cache.set(computer.id, { snapshot: result.value, observedAt });
      return {
        computerId: computer.id, label: computer.label, observedAt, stale: false,
        ...rangeFields(result.value, input.range, input.timeZone, loadedAt),
        incomplete: historyIncomplete(result.value),
      };
    }
    console.warn("[ai-usage] computer usage unavailable", result.reason instanceof Error ? result.reason.name : typeof result.reason);
    const cached = input.cache.get(computer.id);
    return {
      computerId: computer.id, label: computer.label, stale: true,
      observedAt: cached?.observedAt ?? null,
      ...(cached ? rangeFields(cached.snapshot, input.range, input.timeZone, loadedAt) : { summary: null }),
      incomplete: cached ? historyIncomplete(cached.snapshot) : false,
    };
  });
}
