import { Hono, type Context } from "hono";
import { z } from "zod/v4";
import {
  readUsageExport,
  summarizeUsage,
  toUsageStatusSummary,
  usageDay,
  type UsageAgent,
  type UsageStatusSummary,
  type UsageTotals,
} from "@matrix-os/contracts/ai-usage";
import { lifecycleFlagOn, type FlagReader } from "../lifecycle/gate.js";
import { scanUsageRoots, usageRoots } from "@matrix-os/contracts/ai-usage/node";

/**
 * `GET /api/ai-usage/summary` (spec 2792 LC-17): today's spend for the status
 * bar. Owner only. Answers come from a bounded cache (64 time zones, 60 s),
 * swept every minute and cleared on shutdown, so a status bar polling every
 * minute never rescans the computer.
 */
export const SUMMARY_CACHE_MAX = 64;
export const SUMMARY_CACHE_TTL_MS = 60_000;

const QuerySchema = z.strictObject({
  timeZone: z.string().min(1).max(80).regex(/^[A-Za-z0-9_+/-]+$/).optional(),
});

function knownTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch (error: unknown) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

export interface UsageSummaryRouteOptions {
  homePath: string;
  runtimeOwnerId?: string;
  getOwnerId(c: Context): string | null;
  history?: { read(timeZone?: string): Promise<unknown> };
  scan?: typeof scanUsageRoots;
  /** WS-2 feature gate (D25); falls back to MATRIX_FLAGS when absent. */
  flagOn?: FlagReader;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}

export function createUsageSummaryRoutes(options: UsageSummaryRouteOptions) {
  const now = options.now ?? (() => new Date());
  const scan = options.scan ?? scanUsageRoots;
  const cache = new Map<string, { value: UsageStatusSummary; at: number }>();
  const pending = new Map<string, Promise<UsageStatusSummary>>();

  function sweep(at = now().getTime()): void {
    for (const [key, entry] of cache) if (at - entry.at > SUMMARY_CACHE_TTL_MS) cache.delete(key);
  }
  const timer = setInterval(() => sweep(), SUMMARY_CACHE_TTL_MS);
  timer.unref?.();

  async function readSnapshot(timeZone: string) {
    const raw = options.history
      ? await options.history.read(timeZone)
      : await scan(usageRoots(options.homePath), AbortSignal.timeout(30_000));
    return readUsageExport(raw);
  }

  /** This calendar month's daily spend in micro-USD, oldest first (budgets, spec 2792 LC-20). */
  async function readMonthDaily(timeZone: string) {
    const snapshot = await readSnapshot(timeZone);
    const today = usageDay(now().toISOString(), timeZone);
    const days = Number(today.slice(-2));
    const firstDay = today.slice(0, 8) + "01";
    const agentSpend = new Map<string, number>();
    const record = (agent: UsageAgent, rows: UsageTotals[]) => {
      const observed = rows.filter(row => row.requests > 0);
      if (observed.length && observed.every(row => row.unpriced === 0 && row.estimatedUsd !== null)) {
        const usd = observed.reduce((sum, row) => sum + (row.estimatedUsd ?? 0), 0);
        agentSpend.set(agent, Math.round(usd * 1_000_000));
      }
    };
    const agents = ["claude", "codex"] as const;
    let monthDays;
    if (snapshot.history && !snapshot.events.length) {
      // The rolling 30-day report drops day one of a 31-day month. Select
      // the smallest complete window that includes the owner's local month.
      const reports = snapshot.history.reports.filter(report => report.endDay === today && report.days >= days)
        .sort((a, b) => a.days - b.days);
      const monthFor = (agent: UsageAgent | "") => reports.find(report => report.agent === agent)
        ?.summary.daily.filter(row => row.day >= firstDay && row.day <= today);
      monthDays = monthFor("");
      if (!monthDays) throw new Error("Monthly usage report unavailable");
      for (const agent of agents) record(agent, monthFor(agent) ?? []);
    } else {
      const summary = summarizeUsage(snapshot.events, { timeZone, endDay: today, days });
      monthDays = summary.daily;
      for (const agent of agents) record(agent, summary.models.filter(row => row.agent === agent));
    }
    const daily = monthDays.map(row => ({ day: row.day, microUsd: Math.round((row.estimatedUsd ?? 0) * 1_000_000) }));
    return { today, daily, agentSpend, hasUnpriced: monthDays.some(day => day.unpriced > 0) };
  }

  async function compute(timeZone: string): Promise<UsageStatusSummary> {
    const snapshot = await readSnapshot(timeZone);
    const at = now();
    const endDay = usageDay(at.toISOString(), timeZone);
    const report30 = snapshot.history?.reports.find((report) => report.id === "30" && report.agent === "");
    const last30 = report30 && !snapshot.events.length
      ? report30.summary
      : summarizeUsage(snapshot.events, { timeZone, endDay, days: 30 });
    const todayRow = last30.daily.find((day) => day.day === endDay);
    const today = snapshot.events.length
      ? summarizeUsage(snapshot.events, { timeZone, endDay, days: 1 })
      : todayRow
        ? { ...todayRow, sessions: 0, activeDays: 1, daily: [todayRow], models: [] }
        : summarizeUsage([], { timeZone, endDay, days: 1 });
    const todayByHarness = snapshot.events.length ? undefined : snapshot.history?.reports.flatMap(report => {
      if (report.id !== "30" || !report.agent) return [];
      const day = report.summary.daily.find(row => row.day === endDay);
      return day?.requests ? [{ agent: report.agent, estimatedUsd: day.estimatedUsd, tokens: day.tokens }] : [];
    });
    return toUsageStatusSummary({ today, todayByHarness, last30, observedAt: at });
  }

  const routes = new Hono();
  routes.get("/api/ai-usage/summary", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!await lifecycleFlagOn(options.flagOn, options.env, "studio_v2_lifecycle")) {
      return c.json({ error: "unavailable" }, 503);
    }
    const owner = options.getOwnerId(c);
    if (!owner) return c.json({ error: "Sign in to view usage" }, 401);
    if (!options.runtimeOwnerId || !options.homePath) return c.json({ error: "unavailable" }, 503);
    if (owner !== options.runtimeOwnerId) return c.json({ error: "forbidden" }, 403);
    const entries = Object.entries(c.req.queries());
    const query = QuerySchema.safeParse(Object.fromEntries(entries.map(([key, values]) => [key, values[0]])));
    if (!query.success || entries.some(([, values]) => values.length !== 1)) return c.json({ error: "invalid_request" }, 400);
    const timeZone = query.data.timeZone ?? "UTC";
    if (!knownTimeZone(timeZone)) return c.json({ error: "invalid_request" }, 400);

    const at = now().getTime();
    const hit = cache.get(timeZone);
    if (hit && at - hit.at <= SUMMARY_CACHE_TTL_MS) return c.json(hit.value);
    try {
      let task = pending.get(timeZone);
      if (!task) {
        task = compute(timeZone);
        pending.set(timeZone, task);
      }
      const value = await task;
      cache.delete(timeZone);
      cache.set(timeZone, { value, at });
      while (cache.size > SUMMARY_CACHE_MAX) cache.delete(cache.keys().next().value!);
      return c.json(value);
    } catch (error: unknown) {
      console.warn("[ai-usage] summary unavailable", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "unavailable" }, 503);
    } finally {
      pending.delete(timeZone);
    }
  });

  return {
    routes,
    readMonthDaily,
    cacheSize: () => cache.size,
    sweep,
    close() {
      clearInterval(timer);
      cache.clear();
      pending.clear();
    },
  };
}
