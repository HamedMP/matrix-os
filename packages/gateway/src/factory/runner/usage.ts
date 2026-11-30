/**
 * Stage usage (spec 2730 "Runner" 7, "Usage attribution"): a stage run is
 * charged all AI usage recorded on its computer inside its window (one active
 * stage per computer). Usage comes from the AI usage history
 * (`ai_usage_observations`, spec ai-usage) by timestamp; the runner reports
 * deltas every minute and at the end.
 *
 * Cost basis by access source: Matrix AI → `estimated` (the coordinator may
 * reconcile to `metered`); the owner's own login → `api_equivalent` (what the
 * tokens would cost on the API, not money spent); OpenCode and Pi → `unknown`
 * until their collectors exist, and any unpriced event makes the stage `unknown`.
 */
import { readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { sql, type Kysely } from "kysely";
import { estimateUsageUsd, type UsageEvent } from "@matrix-os/contracts/ai-usage";
import { UsageTotalsSchema, type AccessSource, type CostBasis, type FactoryHarness } from "@matrix-os/contracts/factory";
import { LOCAL_USAGE_MACHINE, canonicalHistoryEvent, type CanonicalHistoryRow } from "../../ai-usage/history-repository.js";
import { canonicalHistoryQuery } from "../../ai-usage/history-normalization.js";
import { writePrivateFile } from "./stage-inputs.js";

const MAX_WINDOW_EVENTS = 20_000;
const REPORTED_FILE = "usage-reported.json";
export interface FactoryUsageSource {
  /** Usage events whose timestamp is in [from, to). */
  between(from: Date, to: Date): Promise<UsageEvent[]>;
  refresh?(): Promise<void>; // index the newest records (bounded) before a stage's final sample
}

/**
 * The timestamp-window query over this computer's own usage history (not machines imported by configuration), deduplicated like the history reports.
 * Codex cumulative records overlap its response records; whole sessions go through the history's overlap removal
 * (`canonicalHistoryQuery`) so a cumulative record's baseline is its real predecessor, then the window is applied.
 */
export function createUsageHistoryWindow(options: { db: Kysely<any>; ownerId: string }): FactoryUsageSource {
  return {
    async between(from, to) {
      const [start, end, at] = [sql`${from.toISOString()}::timestamptz`, sql`${to.toISOString()}::timestamptz`, sql`(event->>'timestamp')::timestamptz`]; // instants, not text: offsets vary
      const local = options.db.selectFrom("ai_usage_sources").select("source_id").where("owner_id", "=", options.ownerId).where("machine", "=", LOCAL_USAGE_MACHINE);
      const sessions = options.db.selectFrom("ai_usage_observations").select(sql<string>`event->>'session'`.as("session"))
        .where("owner_id", "=", options.ownerId).where("source_id", "in", local)
        .where(at, ">=", start).where(at, "<", end);
      const canonical = options.db
        .selectFrom("ai_usage_observations")
        .select(["event_id", "event"])
        .distinctOn("event_id")
        .where("owner_id", "=", options.ownerId).where("source_id", "in", local)
        .where(sql<boolean>`((${at} >= ${start} AND ${at} < ${end}) OR event->>'session' IN (${sessions}))`)
        .orderBy("event_id")
        .orderBy(sql`(event->>'output')::bigint`, "desc")
        .orderBy(sql`(event->>'input')::bigint`, "desc")
        .orderBy(at, "asc");
      const { rows } = await sql<CanonicalHistoryRow>`SELECT * FROM (${canonicalHistoryQuery(canonical)}) AS h
        WHERE (h.event->>'timestamp')::timestamptz >= ${start} AND (h.event->>'timestamp')::timestamptz < ${end} LIMIT ${MAX_WINDOW_EVENTS}`.execute(options.db);
      const events: UsageEvent[] = [];
      for (const row of rows) {
        const event = canonicalHistoryEvent(row);
        if (event && event !== "issue") events.push(event);
      }
      return events;
    },
  };
}

export interface UsageReport {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  costBasis: CostBasis;
}

export function costBasisFor(accessSource: AccessSource, harness: FactoryHarness | null): CostBasis {
  if (harness === "opencode" || harness === "pi") return "unknown";
  return accessSource === "matrix_ai" ? "estimated" : "api_equivalent";
}

export function summarizeUsage(events: readonly UsageEvent[], basis: CostBasis): UsageReport {
  const report: UsageReport = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, costBasis: basis };
  let unpriced = false;
  for (const event of events) {
    report.inputTokens += Math.max(0, event.input);
    report.outputTokens += Math.max(0, event.output);
    report.cacheReadTokens += Math.max(0, event.cachedInput);
    report.cacheWriteTokens += Math.max(0, event.cacheWrite);
    const usd = estimateUsageUsd(event);
    if (usd === null) unpriced = true;
    else report.costUsd += usd;
  }
  if (unpriced || basis === "unknown") report.costBasis = "unknown";
  report.costUsd = Math.round(report.costUsd * 1e6) / 1e6;
  return report;
}

/** The usage a stage already queued, saved in its folder so a reattached stage reports only what is new. */
export async function readReportedUsage(stageDir: string): Promise<UsageReport | null> {
  try {
    const parsed = UsageTotalsSchema.safeParse(JSON.parse(await readFile(join(stageDir, REPORTED_FILE), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}
/** Written aside and renamed into place, so a crash mid-write never leaves a torn file that reads as "nothing reported yet". */
export const saveReportedUsage = (stageDir: string, total: UsageReport) => writePrivateFile(join(stageDir, `${REPORTED_FILE}.tmp`), JSON.stringify(total))
  .then(() => rename(join(stageDir, `${REPORTED_FILE}.tmp`), join(stageDir, REPORTED_FILE)));

/** Reports the usage added since the previous report, so the coordinator can sum deltas. */
export function createStageUsageMeter(options: {
  source: FactoryUsageSource | null;
  startedAt: Date;
  accessSource: AccessSource;
  harness: FactoryHarness | null;
  reported?: UsageReport | null; // what a reattached stage's earlier reports already queued
}) {
  const basis = costBasisFor(options.accessSource, options.harness);
  let reported: UsageReport = options.reported ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, costBasis: basis };
  return {
    /** The total so far and the delta since the last report; with `report`, the baseline moves only after it queued the delta. */
    async sample(now: Date, report?: (delta: UsageReport, total: UsageReport) => Promise<void>): Promise<{ total: UsageReport; delta: UsageReport | null }> {
      if (!options.source || options.harness === "opencode" || options.harness === "pi") return { total: reported, delta: null };
      const total = summarizeUsage(await options.source.between(options.startedAt, now), basis);
      const less = (key: "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens") => Math.max(0, total[key] - reported[key]);
      const delta: UsageReport = {
        inputTokens: less("inputTokens"), outputTokens: less("outputTokens"), cacheReadTokens: less("cacheReadTokens"), cacheWriteTokens: less("cacheWriteTokens"),
        costUsd: Math.max(0, Math.round((total.costUsd - reported.costUsd) * 1e6) / 1e6), costBasis: total.costBasis,
      };
      const empty = delta.inputTokens + delta.outputTokens + delta.cacheReadTokens + delta.cacheWriteTokens === 0 && delta.costUsd === 0;
      if (!empty) await report?.(delta, total);
      reported = total;
      return { total, delta: empty ? null : delta };
    },
  };
}
