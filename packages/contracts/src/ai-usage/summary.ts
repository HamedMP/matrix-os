import { mergeUsageEvents } from "./parser.js";
import { reconcileUsageEvents } from "./reconcile.js";
import type {
  UsageAgent,
  UsageEvent,
  UsageCostByType,
  UsageSummary,
  UsageSpeedTotal,
  UsageTotals,
} from "./types.js";
/** USD / million tokens. Reviewed 2026-11-09; intentionally exact model allowlist.
 * https://platform.claude.com/docs/en/about-claude/pricing
 * https://developers.openai.com/api/docs/pricing
 * Cache writes without TTL and long-context/service-tier surcharges remain unpriced.
 */
const prices: Record<string, readonly [number, number, number]> = {
  "claude-sonnet-4-20250514": [3, 0.3, 15],
  "claude-sonnet-4-5-20250929": [3, 0.3, 15],
  "claude-sonnet-4-6": [3, 0.3, 15],
  "claude-opus-4-6": [5, 0.5, 25],
  "claude-opus-4-5-20251101": [5, 0.5, 25],
  "claude-opus-5": [5, 0.5, 25],
  "gpt-5.3-codex": [1.75, 0.175, 14],
  "gpt-5": [1.25, 0.125, 10],
  "gpt-5.4": [2.5, 0.25, 15],
  "gpt-5.5": [5, 0.5, 30],
  "gpt-6.1-sol": [2, 0.1, 10],
  "claude-sonnet-5-5": [2, 0.1, 10],
  "claude-opus-5-5": [4, 0.2, 20],
  "claude-opus-4-8": [5, 0.5, 25],
  "claude-fable-5-1": [10, 0.25, 50],
  "gpt-5.6-sol": [4, 0.4, 20],
};
// Fast API list prices per million input, cache-read and output tokens.
// https://platform.claude.com/docs/en/build-with-claude/fast-mode#pricing
const fastPrices: Record<string, readonly [number, number, number]> = {
  "claude-opus-5": [10, 1, 50],
  "claude-opus-5-5": [8, 0.4, 40],
  "claude-fable-5-2": [16, 0.4, 80],
  "claude-mythos-5-2": [16, 0.4, 80],
};
export const PRICING_VERSION = "api-list-2026-12-10";
export function priceUsageEvent(e: UsageEvent) {
  if (e.observedSpeed === "other") return null;
  const rates = e.observedSpeed === "fast" ? fastPrices : prices;
  if (!Object.hasOwn(rates, e.model)) return null;
  const p = rates[e.model];
  if (!p || e.input + e.cachedInput + e.cacheWrite > 200_000) return null;
  const short = e.cacheWrite5m ?? 0,
    long = e.cacheWrite1h ?? 0;
  if (short + long !== e.cacheWrite) return null;
  const input = e.input * p[0];
  const cacheRead = e.cachedInput * p[1];
  const output = e.output * p[2];
  const cacheWriteShort = short * p[0] * 1.25;
  const cacheWriteLong = long * p[0] * 2;
  return {
    totalUsd: (input + cacheRead + output + cacheWriteShort + cacheWriteLong) / 1e6,
    costByType: {
      inputUsd: input / 1e6,
      cacheReadUsd: cacheRead / 1e6,
      cacheWriteUsd: (cacheWriteShort + cacheWriteLong) / 1e6,
      outputUsd: output / 1e6,
      cacheSavingsUsd: ((e.cachedInput + e.cacheWrite) * p[0] - cacheRead - cacheWriteShort - cacheWriteLong) / 1e6,
      requests: 1,
    } satisfies UsageCostByType,
  };
}

export function estimateUsageUsd(e: UsageEvent): number | null {
  return priceUsageEvent(e)?.totalUsd ?? null;
}

export function addCostByType(summary: UsageSummary, next: UsageCostByType) {
  const totals = summary.costByType;
  if (!totals) {
    summary.costByType = { ...next };
    return;
  }
  totals.inputUsd += next.inputUsd;
  totals.cacheReadUsd += next.cacheReadUsd;
  totals.cacheWriteUsd += next.cacheWriteUsd;
  totals.outputUsd += next.outputUsd;
  totals.cacheSavingsUsd += next.cacheSavingsUsd;
  totals.requests += next.requests;
}

/** Constructing a formatter costs far more than using one; a report formats every event. */
export function usageDayFormatter(timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return (timestamp: string) => {
    const parts = formatter.formatToParts(new Date(timestamp));
    const part = (type: string) => parts.find((p) => p.type === type)?.value;
    return `${part("year")}-${part("month")}-${part("day")}`;
  };
}
export function usageDay(timestamp: string, timeZone: string): string {
  return usageDayFormatter(timeZone)(timestamp);
}
export function shiftUsageDay(day: string, offset: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + offset * 86400000)
    .toISOString()
    .slice(0, 10);
}
const empty = (): UsageTotals => ({
  tokens: 0,
  input: 0,
  cachedInput: 0,
  cacheWrite: 0,
  output: 0,
  requests: 0,
  estimatedUsd: null,
  unpriced: 0,
});
/** Publish only observed speed classes. Any unpriced request leaves its class cost unknown. */
export function addSpeedTotal(summary: UsageSummary, next: UsageSpeedTotal) {
  const rows = summary.bySpeed ??= [];
  const row = rows.find(item => item.speed === next.speed);
  if (!row) {
    if (next.speed === "standard") rows.unshift({ ...next });
    else rows.push({ ...next });
    return;
  }
  row.requests += next.requests;
  row.unpriced += next.unpriced;
  row.estimatedUsd = row.estimatedUsd === null || next.estimatedUsd === null ? null : row.estimatedUsd + next.estimatedUsd;
}

export function recordUsageSpeed(summary: UsageSummary, event: UsageEvent, price: number | null) {
  const speed = event.observedSpeed;
  if (speed && speed !== "other") addSpeedTotal(summary, { speed, requests: 1, estimatedUsd: price, unpriced: price === null ? 1 : 0 });
}
export function addUsageEvent(t: UsageTotals, e: UsageEvent, price: number | null) {
  t.input += e.input;
  t.cachedInput += e.cachedInput;
  t.cacheWrite += e.cacheWrite;
  t.output += e.output;
  t.tokens += e.input + e.cachedInput + e.cacheWrite + e.output;
  t.requests++;
  if (price === null) t.unpriced++;
  else t.estimatedUsd = (t.estimatedUsd ?? 0) + price;
}
export function summarizeUsage(
  events: UsageEvent[],
  options: {
    timeZone: string;
    endDay: string;
    days: number;
    agent?: UsageAgent;
  },
): UsageSummary {
  if (
    !Number.isInteger(options.days) ||
    options.days < 1 ||
    options.days > 366 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(options.endDay)
  )
    throw new RangeError("Invalid usage range");
  const daily = Array.from({ length: options.days }, (_, i) => ({
    day: shiftUsageDay(options.endDay, i - options.days + 1),
    ...empty(),
  }));
  const models: UsageSummary["models"] = [],
    sessions = new Set<string>(); // Per-call, capped by MAX_USAGE_EVENTS and discarded on return.
  const byDay = new Map(daily.map((day) => [day.day, day]));
  const byModel = new Map<string, UsageSummary["models"][number]>(); // Same event cap.
  const dayOf = usageDayFormatter(options.timeZone);
  const total: UsageSummary = {
    ...empty(),
    daily,
    models,
    sessions: 0,
    activeDays: 0,
  };
  for (const e of reconcileUsageEvents(mergeUsageEvents(events).events).events) {
    if (options.agent && options.agent !== e.agent) continue;
    const bucket = byDay.get(dayOf(e.timestamp));
    if (!bucket) continue;
    const priced = priceUsageEvent(e);
    const price = priced?.totalUsd ?? null;
    addUsageEvent(total, e, price);
    recordUsageSpeed(total, e, price);
    if (priced) addCostByType(total, priced.costByType);
    addUsageEvent(bucket, e, price);
    const modelKey = `${e.agent}:${e.model}`;
    let row = byModel.get(modelKey);
    if (!row) {
      row = { ...empty(), agent: e.agent, model: e.model };
      models.push(row);
      byModel.set(modelKey, row);
    }
    addUsageEvent(row, e, price);
    const session = `${e.agent}:${e.session}`;
    sessions.add(session);
  }
  total.sessions = sessions.size;
  total.activeDays = daily.filter((d) => d.requests > 0).length;
  models.sort((a, b) => b.tokens - a.tokens);
  return total;
}
