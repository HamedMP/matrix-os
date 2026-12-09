import { z } from "zod/v4";
import type { UsageAgent, UsageSummary } from "./types.js";

/**
 * `GET /api/ai-usage/summary` (spec 2792 LC-17, Figma 11.2 3077:27160): what
 * the status-bar spend segment and its popover show. Money is integer
 * micro-USD. `empty` means nothing was recorded in 30 days: the segment is
 * hidden, never "$0.00". Values are stale 10 minutes after `observedAt`.
 */
export const USAGE_STATUS_STALE_AFTER_MS = 10 * 60_000;

const MicroUsd = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const UsageStatusSummarySchema = z.object({
  empty: z.boolean(),
  /** Null when today's cost is unknown (unpriced models only). */
  todayMicroUsd: MicroUsd.nullable(),
  last30MicroUsd: MicroUsd.nullable(),
  /** One point per day, oldest first, at most 30. */
  sparkline: z.array(MicroUsd).max(30),
  byHarness: z.array(z.object({
    harness: z.enum(["claude", "codex"]),
    todayMicroUsd: MicroUsd.nullable(),
    todayTokens: z.number().int().min(0),
  }).strict()).max(16),
  observedAt: z.iso.datetime(),
}).strict();
export type UsageStatusSummary = z.infer<typeof UsageStatusSummarySchema>;

const micro = (usd: number | null) => (usd === null ? null : Math.round(usd * 1_000_000));

/** Builds the status summary from today's and the 30-day summaries of one computer. */
export function toUsageStatusSummary(input: {
  today: UsageSummary;
  last30: UsageSummary;
  observedAt: Date;
}): UsageStatusSummary {
  const byHarness = new Map<UsageAgent, { usd: number | null; tokens: number }>();
  for (const model of input.today.models) {
    const row = byHarness.get(model.agent) ?? { usd: null, tokens: 0 };
    if (model.estimatedUsd !== null) row.usd = (row.usd ?? 0) + model.estimatedUsd;
    row.tokens += model.tokens;
    byHarness.set(model.agent, row);
  }
  return {
    empty: input.last30.requests === 0,
    todayMicroUsd: input.today.requests === 0 ? 0 : micro(input.today.estimatedUsd),
    last30MicroUsd: micro(input.last30.estimatedUsd),
    sparkline: input.last30.daily.slice(-30).map((day) => micro(day.estimatedUsd) ?? 0),
    byHarness: [...byHarness.entries()].map(([harness, row]) => ({
      harness, todayMicroUsd: micro(row.usd), todayTokens: row.tokens,
    })),
    observedAt: input.observedAt.toISOString(),
  };
}

export function usageStatusIsStale(summary: Pick<UsageStatusSummary, "observedAt">, now: Date): boolean {
  return now.getTime() - Date.parse(summary.observedAt) > USAGE_STATUS_STALE_AFTER_MS;
}
