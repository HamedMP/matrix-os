/**
 * `usage.summary`, backed by the AI usage history in `ai-usage/` (spec 2797 →
 * Operations to add): one row per day and agent for the chosen range, so a
 * chart can stack Claude and Codex. Days with no estimated price are left out
 * of `usd` rather than drawn as zero. A runtime without the usage history
 * (`MATRIX_AI_USAGE_HISTORY` off) has no recorded usage: it answers no rows,
 * which a block draws as its empty state. Only the asked range's reports are
 * read, so a long "All available history" report cannot fail the answer.
 */
import { z } from "zod/v4";
import type { AppOsInput } from "@matrix-os/contracts/app-os";
import { OpError, type CallHandler } from "./types.js";

/** `startUsageHistory(...)`'s reader. */
export interface UsagePort {
  read(timeZone?: string): Promise<unknown>;
}

const Day = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  tokens: z.number().finite().min(0),
  requests: z.number().finite().min(0),
  estimatedUsd: z.number().finite().min(0).nullable(),
});
const HistorySchema = z.object({
  history: z.object({
    reports: z.array(z.object({ id: z.string().max(40), agent: z.string().max(40), summary: z.unknown() })).max(1_000),
  }),
});
/** A range report of up to 365 days; "All available history" and years are never read here. */
const SummarySchema = z.object({ daily: z.array(Day).max(400) });

export function usageOperations(port: UsagePort | undefined): Record<string, CallHandler> {
  return {
    "usage.summary": {
      kind: "call",
      run: async (input: AppOsInput<"usage.summary">) => {
        if (!port) return [];
        const parsed = HistorySchema.safeParse(await port.read());
        if (!parsed.success) throw new OpError("unavailable");
        const days = input.days ?? "30";
        const metric = input.metric ?? "tokens";
        const rows: Array<{ date: string; amount: number; kind: "claude" | "codex" }> = [];
        for (const report of parsed.data.history.reports) {
          if (report.id !== days || (report.agent !== "claude" && report.agent !== "codex")) continue;
          const summary = SummarySchema.safeParse(report.summary);
          if (!summary.success) throw new OpError("unavailable");
          for (const day of summary.data.daily) {
            const amount = metric === "usd" ? day.estimatedUsd : metric === "requests" ? day.requests : day.tokens;
            if (amount !== null) rows.push({ date: day.day, amount, kind: report.agent });
          }
        }
        return rows.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
      },
    },
  };
}
