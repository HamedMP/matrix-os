import { addCostByType, addSpeedTotal } from "./summary.js";
import type { UsageAgent, UsageSummary, UsageTotals } from "./types.js";

/**
 * AI usage across all computers (spec 2792 LC-16, Figma 3g.2 3077:27602).
 * Each computer is read once per range; this merges the per-computer
 * summaries. A computer that did not answer in time keeps its last summary
 * and is marked stale, never dropped from the total.
 */
export const MAX_FLEET_COMPUTERS = 32;

export interface FleetComputerUsage {
  computerId: string;
  label: string;
  /** Null when the computer has never answered. */
  summary: UsageSummary | null;
  /** When `summary` was read. */
  observedAt: string | null;
  stale: boolean;
  /** The computer's history is still indexing or some folders could not be read. */
  incomplete?: boolean;
  /** The time zone this computer's day buckets follow, when it sent an indexed report. */
  dayTimeZone?: string;
  /** The report has no session count for this range, so `summary.sessions` is not a measured zero. */
  sessionsUnknown?: boolean;
  /** No report covers this range on this computer; its summary is empty, not a confirmed zero. */
  rangeUnavailable?: boolean;
}

export interface FleetShare {
  estimatedUsd: number | null;
  tokens: number;
  requests: number;
  /** 0-1; cost share when any cost is known, else token share. */
  share: number;
  /** 0-1 share of tokens, for the Tokens view. */
  tokenShare: number;
}

export interface FleetUsage {
  summary: UsageSummary;
  computers: Array<FleetShare & { computerId: string; label: string; stale: boolean; observedAt: string | null; answered: boolean; incomplete: boolean }>;
  agents: Array<FleetShare & { agent: UsageAgent }>;
  /** True when no computer recorded a single request: render L6.6, never "$0.00". */
  empty: boolean;
  /** Some answered computer's history is incomplete: never treat its zero as confirmed. */
  incomplete: boolean;
}

const totals = (): UsageTotals => ({
  tokens: 0, input: 0, cachedInput: 0, cacheWrite: 0, output: 0, requests: 0, estimatedUsd: null, unpriced: 0,
});

function addTotals(target: UsageTotals, source: UsageTotals): void {
  target.tokens += source.tokens;
  target.input += source.input;
  target.cachedInput += source.cachedInput;
  target.cacheWrite += source.cacheWrite;
  target.output += source.output;
  target.requests += source.requests;
  target.unpriced += source.unpriced;
  if (source.estimatedUsd !== null) target.estimatedUsd = (target.estimatedUsd ?? 0) + source.estimatedUsd;
}

function shares<T extends { estimatedUsd: number | null; tokens: number }>(rows: T[]): Array<T & { share: number; tokenShare: number }> {
  const cost = rows.reduce((sum, row) => sum + (row.estimatedUsd ?? 0), 0);
  const tokens = rows.reduce((sum, row) => sum + row.tokens, 0);
  return rows.map((row) => ({
    ...row,
    share: cost > 0 ? (row.estimatedUsd ?? 0) / cost : tokens > 0 ? row.tokens / tokens : 0,
    tokenShare: tokens > 0 ? row.tokens / tokens : 0,
  }));
}

export function mergeFleetUsage(parts: readonly FleetComputerUsage[]): FleetUsage {
  const bounded = parts.slice(0, MAX_FLEET_COMPUTERS);
  const summary: UsageSummary = { ...totals(), sessions: 0, activeDays: 0, daily: [], models: [] };
  const daily = new Map<string, UsageTotals & { day: string }>();
  const models = new Map<string, UsageTotals & { agent: UsageAgent; model: string }>();
  for (const part of bounded) {
    if (!part.summary) continue;
    addTotals(summary, part.summary);
    if (part.summary.costByType) addCostByType(summary, part.summary.costByType);
    for (const row of part.summary.bySpeed ?? []) addSpeedTotal(summary, row);
    summary.sessions += part.summary.sessions;
    for (const day of part.summary.daily) {
      let row = daily.get(day.day);
      if (!row) {
        row = { ...totals(), day: day.day };
        daily.set(day.day, row);
      }
      addTotals(row, day);
    }
    for (const model of part.summary.models) {
      const key = `${model.agent}\u0000${model.model}`;
      let row = models.get(key);
      if (!row) {
        row = { ...totals(), agent: model.agent, model: model.model };
        models.set(key, row);
      }
      addTotals(row, model);
    }
  }
  summary.daily = [...daily.values()].sort((a, b) => a.day.localeCompare(b.day));
  summary.activeDays = summary.daily.filter((day) => day.requests > 0).length;
  summary.models = [...models.values()].sort((a, b) => (b.estimatedUsd ?? 0) - (a.estimatedUsd ?? 0) || b.tokens - a.tokens);

  const computers = shares(bounded.map((part) => ({
    computerId: part.computerId,
    label: part.label,
    stale: part.stale,
    observedAt: part.observedAt,
    answered: part.summary !== null,
    incomplete: part.incomplete === true,
    estimatedUsd: part.summary?.estimatedUsd ?? null,
    tokens: part.summary?.tokens ?? 0,
    requests: part.summary?.requests ?? 0,
  })));

  const byAgent = new Map<UsageAgent, { estimatedUsd: number | null; tokens: number; requests: number }>();
  for (const model of summary.models) {
    const row = byAgent.get(model.agent) ?? { estimatedUsd: null, tokens: 0, requests: 0 };
    if (model.estimatedUsd !== null) row.estimatedUsd = (row.estimatedUsd ?? 0) + model.estimatedUsd;
    row.tokens += model.tokens;
    row.requests += model.requests;
    byAgent.set(model.agent, row);
  }
  const agents = shares([...byAgent.entries()].map(([agent, row]) => ({ agent, ...row })))
    .sort((a, b) => b.share - a.share);

  return { summary, computers, agents, empty: summary.requests === 0, incomplete: computers.some((row) => row.incomplete) };
}
