import { estimateUsageUsd, readUsageExport, type UsageAgent, type UsageHistoryReport, type UsageSummary, type UsageTotals } from "@matrix-os/contracts/ai-usage";
import { currentBearer } from "@/platform/client";

/**
 * Settings · AI usage (3g.2 `3077:27602`): the coding-agent history each computer indexes
 * (`GET /api/ai-usage`), merged across the computers the owner picks, reduced to one view model.
 * Pure helpers below are unit-tested; the page only renders `UsageView`.
 */

export type UsageRange = "24h" | "7d" | "30d" | "90d";
export type UsageMode = "cost" | "tokens" | "limits";
export const RANGE_REPORT: Record<UsageRange, string> = { "24h": "7", "7d": "7", "30d": "30", "90d": "90" };

export type UsageReports = readonly UsageHistoryReport[];

/** One computer's reports (`?runtime=` for every slot but the primary). A cold index can take a while: 65 s. */
export async function fetchUsageReports(slot: string, signal?: AbortSignal): Promise<UsageReports> {
  const token = await currentBearer();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const query = new URLSearchParams({ timeZone: zone });
  if (slot !== "primary") query.set("runtime", slot);
  const deadline = AbortSignal.timeout(65_000);
  const response = await fetch(`/api/ai-usage?${query.toString()}`, {
    headers: { authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  if (!response.ok) throw new Error(`usage unavailable (${response.status})`);
  const parsed = readUsageExport(await response.json());
  return parsed.history?.reports ?? [];
}

const TOTAL_KEYS = ["tokens", "input", "cachedInput", "cacheWrite", "output", "requests", "unpriced"] as const;

function addTotals<T extends UsageTotals>(a: T, b: UsageTotals): T {
  const next = { ...a };
  for (const key of TOTAL_KEYS) next[key] = a[key] + b[key];
  next.estimatedUsd = a.estimatedUsd == null && b.estimatedUsd == null ? null : (a.estimatedUsd ?? 0) + (b.estimatedUsd ?? 0);
  return next;
}

function mergeSummary(a: UsageSummary, b: UsageSummary): UsageSummary {
  const daily = new Map(a.daily.map((day) => [day.day, day]));
  for (const day of b.daily) daily.set(day.day, daily.has(day.day) ? addTotals(daily.get(day.day)!, day) : day);
  const models = new Map(a.models.map((model) => [`${model.agent}:${model.model}`, model]));
  for (const model of b.models) {
    const key = `${model.agent}:${model.model}`;
    models.set(key, models.has(key) ? addTotals(models.get(key)!, model) : model);
  }
  return {
    ...addTotals(a, b),
    sessions: a.sessions + b.sessions,
    activeDays: Math.max(a.activeDays, b.activeDays),
    daily: [...daily.values()].sort((x, y) => x.day.localeCompare(y.day)),
    models: [...models.values()],
  };
}

/** Sums the same report (id + agent) across computers. */
export function mergeReports(perComputer: readonly UsageReports[]): UsageHistoryReport[] {
  const merged = new Map<string, UsageHistoryReport>();
  for (const reports of perComputer) {
    for (const report of reports) {
      const key = `${report.id}|${report.agent}`;
      const existing = merged.get(key);
      merged.set(key, existing ? { ...existing, endDay: existing.endDay > report.endDay ? existing.endDay : report.endDay, summary: mergeSummary(existing.summary, report.summary) } : report);
    }
  }
  return [...merged.values()];
}

/** USD per token for one counter of one model, probed through the shared price list (null when unpriced). */
function unitPrice(agent: UsageAgent, model: string, counter: "input" | "cachedInput" | "cacheWrite" | "output"): number | null {
  const probe = 100_000;
  const usd = estimateUsageUsd({
    id: "probe", session: "probe", agent, model, timestamp: "2026-01-01T00:00:00Z",
    input: counter === "input" ? probe : 0, cachedInput: counter === "cachedInput" ? probe : 0,
    cacheWrite: counter === "cacheWrite" ? probe : 0, output: counter === "output" ? probe : 0,
    ...(counter === "cacheWrite" ? { cacheWrite5m: probe, cacheWrite1h: 0 } : {}),
  });
  return usd == null ? null : usd / probe;
}

export interface HarnessUsage { agent: UsageAgent; usd: number | null; tokens: number; sessions: number; requests: number; share: number }
export interface ModelUsage { agent: UsageAgent; model: string; usd: number | null; tokens: number; share: number }
export interface DayUsage { day: string; usd: number | null; tokens: number; byAgent: Partial<Record<UsageAgent, number>> }
export interface UsageView {
  startDay: string;
  endDay: string;
  usd: number | null;
  tokens: number;
  sessions: number;
  requests: number;
  unpriced: number;
  harnesses: HarnessUsage[];
  days: DayUsage[];
  models: ModelUsage[];
  totals: { processed: number; cachedInput: number; uncachedInput: number; output: number; cacheSavings: number | null };
  costByType: { input: number; cacheRead: number; cacheWrite: number; output: number } | null;
}

const AGENTS: readonly UsageAgent[] = ["codex", "claude"];

/** The usage view for a range, an optional harness filter and a measure (cost ranks by $, tokens by tokens). */
export function usageView(reports: UsageReports, range: UsageRange, agent: UsageAgent | "all", mode: UsageMode = "cost"): UsageView | null {
  const id = RANGE_REPORT[range];
  const pick = (who: UsageAgent | "") => reports.find((report) => report.id === id && report.agent === who) ?? null;
  const main = pick(agent === "all" ? "" : agent);
  if (!main) return null;
  const lastDay = (summary: UsageSummary) => summary.daily.find((day) => day.day === main.endDay) ?? null;
  const daySlice = range === "24h";
  const totalsOf = (summary: UsageSummary): UsageTotals & { sessions: number } => {
    if (!daySlice) return { ...summary, sessions: summary.sessions };
    const day = lastDay(summary);
    return day ? { ...day, sessions: 0 } : { tokens: 0, input: 0, cachedInput: 0, cacheWrite: 0, output: 0, requests: 0, estimatedUsd: null, unpriced: 0, sessions: 0 };
  };

  const total = totalsOf(main.summary);
  const harnessReports = (agent === "all" ? AGENTS : [agent]).map((who) => ({ who, report: pick(who) })).filter((entry) => entry.report);
  const value = (usd: number | null, tokens: number) => (mode === "tokens" ? tokens : usd ?? 0);
  const totalValue = value(total.estimatedUsd, total.tokens);
  const harnesses: HarnessUsage[] = harnessReports.map(({ who, report }) => {
    const totals = totalsOf(report!.summary);
    return { agent: who, usd: totals.estimatedUsd, tokens: totals.tokens, sessions: totals.sessions, requests: totals.requests, share: totalValue > 0 ? value(totals.estimatedUsd, totals.tokens) / totalValue : 0 };
  }).filter((row) => row.tokens > 0 || (row.usd ?? 0) > 0).sort((a, b) => value(b.usd, b.tokens) - value(a.usd, a.tokens));

  const daily = daySlice ? main.summary.daily.filter((day) => day.day === main.endDay) : main.summary.daily;
  const days: DayUsage[] = daily.map((day) => {
    const byAgent: Partial<Record<UsageAgent, number>> = {};
    for (const { who, report } of harnessReports) {
      const match = report!.summary.daily.find((candidate) => candidate.day === day.day);
      byAgent[who] = mode === "tokens" ? match?.tokens ?? 0 : match?.estimatedUsd ?? 0;
    }
    return { day: day.day, usd: day.estimatedUsd, tokens: day.tokens, byAgent };
  });

  const models: ModelUsage[] = daySlice ? [] : main.summary.models
    .map((model) => ({ agent: model.agent, model: model.model, usd: model.estimatedUsd, tokens: model.tokens, share: totalValue > 0 ? value(model.estimatedUsd, model.tokens) / totalValue : 0 }))
    .sort((a, b) => value(b.usd, b.tokens) - value(a.usd, a.tokens));

  let costByType: UsageView["costByType"] = null;
  let cacheSavings: number | null = null;
  if (!daySlice && main.summary.models.length) {
    costByType = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    cacheSavings = 0;
    for (const model of main.summary.models) {
      const price = (counter: "input" | "cachedInput" | "cacheWrite" | "output") => unitPrice(model.agent, model.model, counter) ?? 0;
      costByType.input += model.input * price("input");
      costByType.cacheRead += model.cachedInput * price("cachedInput");
      costByType.cacheWrite += model.cacheWrite * price("cacheWrite");
      costByType.output += model.output * price("output");
      cacheSavings += model.cachedInput * (price("input") - price("cachedInput"));
    }
  }

  return {
    startDay: daily[0]?.day ?? main.endDay,
    endDay: main.endDay,
    usd: total.estimatedUsd,
    tokens: total.tokens,
    sessions: total.sessions,
    requests: total.requests,
    unpriced: total.unpriced,
    harnesses,
    days,
    models,
    totals: { processed: total.input + total.cachedInput + total.cacheWrite, cachedInput: total.cachedInput, uncachedInput: total.input, output: total.output, cacheSavings },
    costByType,
  };
}

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const USD0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export function formatUsd(value: number | null, whole = false): string {
  if (value == null) return "—";
  return (whole ? USD0 : USD).format(value);
}

/** 5,850,000,000 -> "5.85B"; 14,700,000 -> "14.7M"; 9,200 -> "9.2K". */
export function formatTokens(value: number): string {
  const units: Array<[number, string]> = [[1e9, "B"], [1e6, "M"], [1e3, "K"]];
  for (const [size, suffix] of units) {
    if (value >= size) return `${Number((value / size).toPrecision(3)).toString()}${suffix}`;
  }
  return String(Math.round(value));
}

/** "2026-11-08" -> "Nov 8". */
export function formatDay(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}
