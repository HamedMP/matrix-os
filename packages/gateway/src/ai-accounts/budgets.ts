import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sql, type Kysely } from "kysely";
import { z } from "zod/v4";
import { lifecycleFlagOn, type FlagReader } from "../lifecycle/gate.js";
import {
  BudgetsSchema,
  BudgetsUpdateSchema,
  forecastMonthEnd,
  reachedThresholds,
  type Budget,
  type Budgets,
  type BudgetsUpdate,
} from "@matrix-os/contracts/ai-accounts";

/**
 * Budgets (spec 2792 LC-20): caps in the owner's Postgres with one revision
 * row checked in the write; 80% and 100% thresholds recorded once per period
 * by a unique row (ON CONFLICT DO NOTHING), so each fires exactly once.
 */
export class BudgetRevisionConflict extends Error {
  constructor() { super("revision_conflict"); this.name = "BudgetRevisionConflict"; }
}

export class BudgetRepository {
  constructor(readonly db: Kysely<any>) {}

  async bootstrap(): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      await sql`CREATE TABLE IF NOT EXISTS ai_usage_budget_meta (id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id), revision INTEGER NOT NULL CHECK (revision >= 1))`.execute(tx);
      await sql`
        CREATE TABLE IF NOT EXISTS ai_usage_budgets (
          scope TEXT NOT NULL CHECK (scope IN ('owner', 'project', 'agent')),
          scope_id TEXT NOT NULL,
          label TEXT NOT NULL,
          cap_micro_usd BIGINT NOT NULL CHECK (cap_micro_usd > 0),
          on_cap TEXT NOT NULL CHECK (on_cap IN ('switch', 'pause', 'ask')),
          position INTEGER NOT NULL,
          PRIMARY KEY (scope, scope_id)
        )`.execute(tx);
      await sql`
        CREATE TABLE IF NOT EXISTS ai_usage_budget_events (
          scope TEXT NOT NULL, scope_id TEXT NOT NULL, period TEXT NOT NULL,
          threshold INTEGER NOT NULL CHECK (threshold IN (80, 100)),
          fired_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (scope, scope_id, period, threshold)
        )`.execute(tx);
    });
  }

  async read(): Promise<{ budgets: Budget[]; revision: number }> {
    const meta = await this.db.selectFrom("ai_usage_budget_meta").select("revision").executeTakeFirst();
    const rows = await this.db.selectFrom("ai_usage_budgets").selectAll().orderBy("position").execute();
    return {
      revision: meta?.revision ?? 0,
      budgets: rows.map((row) => ({
        scope: row.scope, scopeId: row.scope_id, label: row.label, capMicroUsd: Number(row.cap_micro_usd), onCap: row.on_cap,
      })),
    };
  }

  async update(input: BudgetsUpdate): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      if (input.baseRevision === 0) {
        const inserted = await sql`INSERT INTO ai_usage_budget_meta (id, revision) VALUES (true, 1) ON CONFLICT (id) DO NOTHING RETURNING id`.execute(tx);
        if (inserted.rows.length === 0) throw new BudgetRevisionConflict();
      } else {
        const updated = await tx.updateTable("ai_usage_budget_meta").set({ revision: sql`revision + 1` })
          .where("revision", "=", input.baseRevision).returning("id").executeTakeFirst();
        if (!updated) throw new BudgetRevisionConflict();
      }
      await tx.deleteFrom("ai_usage_budgets").execute();
      for (const [position, budget] of input.budgets.entries()) {
        await tx.insertInto("ai_usage_budgets").values({
          scope: budget.scope, scope_id: budget.scopeId, label: budget.label,
          cap_micro_usd: budget.capMicroUsd, on_cap: budget.onCap, position,
        }).execute();
      }
    });
  }

  /** Records reached thresholds; returns the ones that fired now (each fires once per period). */
  async recordThresholds(budget: Pick<Budget, "scope" | "scopeId">, period: string, reached: ReadonlyArray<80 | 100>): Promise<Array<80 | 100>> {
    const fired: Array<80 | 100> = [];
    for (const threshold of reached) {
      const inserted = await sql`
        INSERT INTO ai_usage_budget_events (scope, scope_id, period, threshold)
        VALUES (${budget.scope}, ${budget.scopeId}, ${period}, ${threshold})
        ON CONFLICT DO NOTHING RETURNING threshold`.execute(this.db);
      if (inserted.rows.length) fired.push(threshold);
    }
    return fired;
  }
}

const QuerySchema = z.strictObject({ timeZone: z.string().min(1).max(80).regex(/^[A-Za-z0-9_+/-]+$/).optional() });

export function createBudgetRoutes(options: {
  repository: () => Promise<BudgetRepository | null>;
  readMonthDaily(timeZone: string): Promise<{ today: string; daily: Array<{ day: string; microUsd: number }>; agentSpend?: ReadonlyMap<string, number>; hasUnpriced?: boolean }>;
  runtimeOwnerId?: string;
  getOwnerId(c: Context): string | null;
  /** Called once per threshold per period (WS-2 event `budget.threshold`). */
  onThreshold?: (event: { scope: string; scopeId: string; period: string; threshold: 80 | 100 }) => void;
  /** WS-2 feature gate (D25); falls back to MATRIX_FLAGS when absent. */
  flagOn?: FlagReader;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  const routes = new Hono();
  routes.use("/api/ai/budgets", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!await lifecycleFlagOn(options.flagOn, options.env, "studio_v2_lifecycle")) return c.json({ error: "unavailable" }, 503);
    const owner = options.getOwnerId(c);
    if (!owner) return c.json({ error: "unauthorized" }, 401);
    if (!options.runtimeOwnerId) return c.json({ error: "unavailable" }, 503);
    if (owner !== options.runtimeOwnerId) return c.json({ error: "forbidden" }, 403);
    await next();
  });

  async function snapshot(repository: BudgetRepository, timeZone: string): Promise<Budgets> {
    const stored = await repository.read();
    let usage: Awaited<ReturnType<typeof options.readMonthDaily>> | null = null;
    try {
      usage = await options.readMonthDaily(timeZone);
    } catch (error: unknown) {
      console.warn("[budgets] usage unavailable", error instanceof Error ? error.name : typeof error);
    }
    const today = usage?.today ?? now().toISOString().slice(0, 10);
    const period = today.slice(0, 7);
    const priced = usage ? forecastMonthEnd({ daily: usage.daily, today }) : null;
    const forecast = usage?.hasUnpriced ? null : priced;
    let cumulative = 0;
    const budgets = [];
    for (const budget of stored.budgets) {
      let spent: number | null = null;
      if (budget.scope === "owner") spent = forecast?.spentMicroUsd ?? null;
      if (budget.scope === "agent") spent = usage?.agentSpend?.get(budget.scopeId) ?? null;
      // Priced requests alone can reach an owner threshold even when the full estimate is unknown.
      const reached = reachedThresholds(budget.scope === "owner" ? priced?.spentMicroUsd ?? null : spent, budget.capMicroUsd);
      for (const threshold of await repository.recordThresholds(budget, period, reached)) {
        options.onThreshold?.({ scope: budget.scope, scopeId: budget.scopeId, period, threshold });
      }
      budgets.push({ ...budget, spentMicroUsd: spent, reached });
    }
    return BudgetsSchema.parse({
      period,
      budgets,
      spentMicroUsd: forecast ? forecast.spentMicroUsd : null,
      forecastMicroUsd: forecast?.forecastMicroUsd ?? null,
      daily: (usage && !usage.hasUnpriced ? usage.daily : []).map((day) => ({ day: day.day, cumulativeMicroUsd: (cumulative += day.microUsd) })),
      revision: stored.revision,
      observedAt: now().toISOString(),
    });
  }

  const timeZoneOf = (c: Context) => {
    const parsed = QuerySchema.safeParse(Object.fromEntries(Object.entries(c.req.queries()).map(([key, values]) => [key, values[0]])));
    return parsed.success ? parsed.data.timeZone ?? "UTC" : null;
  };

  routes.get("/api/ai/budgets", async (c) => {
    const timeZone = timeZoneOf(c);
    if (!timeZone) return c.json({ error: "invalid_request" }, 400);
    const repository = await options.repository();
    if (!repository) return c.json({ error: "unavailable" }, 503);
    try { return c.json(await snapshot(repository, timeZone)); } catch (error: unknown) {
      console.error("[budgets] read failed", error instanceof Error ? error.name : typeof error);
      return c.json({ error: "unavailable" }, 503);
    }
  });

  routes.put("/api/ai/budgets", bodyLimit({ maxSize: 8 * 1024, onError: (c) => c.json({ error: "invalid_request" }, 413) }), async (c) => {
    const timeZone = timeZoneOf(c);
    if (!timeZone) return c.json({ error: "invalid_request" }, 400);
    let body: unknown;
    try { body = await c.req.json(); } catch (error: unknown) {
      if (error instanceof SyntaxError) return c.json({ error: "invalid_request" }, 400);
      throw error;
    }
    const update = BudgetsUpdateSchema.safeParse(body);
    if (!update.success) return c.json({ error: "invalid_request" }, 400);
    const repository = await options.repository();
    if (!repository) return c.json({ error: "unavailable" }, 503);
    try {
      await repository.update(update.data);
      return c.json(await snapshot(repository, timeZone));
    } catch (error: unknown) {
      if (error instanceof BudgetRevisionConflict) return c.json({ error: "revision_conflict" }, 409);
      console.error("[budgets] update failed", error instanceof Error ? error.name : typeof error);
      return c.json({ error: "unavailable" }, 503);
    }
  });
  return routes;
}
