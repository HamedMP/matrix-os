import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BudgetsSchema } from "@matrix-os/contracts/ai-accounts";
import { BudgetRepository, createBudgetRoutes } from "../../../packages/gateway/src/ai-accounts/budgets.js";

// Spec 2792 LC-20 (E6), real SQL via PGlite. User outcome: a monthly cap with
// a forecast, and alerts at 80% and 100% exactly once each per month.
// Faults caught: a threshold firing twice, a stale write accepted, project
// spend shown as $0 when it is unknown, "on track" with no spend.
let db: Kysely<any>;
let repository: BudgetRepository;
beforeEach(async () => {
  const pglite = await KyselyPGlite.create();
  db = new Kysely<any>({ dialect: pglite.dialect });
  repository = new BudgetRepository(db);
  await repository.bootstrap();
});
afterEach(async () => { await db.destroy(); });

function setup(daily: Array<{ day: string; microUsd: number }>, agentSpend?: ReadonlyMap<string, number>, hasUnpriced = false) {
  const onThreshold = vi.fn();
  const root = new Hono();
  root.route("/", createBudgetRoutes({
    repository: async () => repository,
    readMonthDaily: async () => ({ today: "2026-12-08", daily, agentSpend, hasUnpriced }),
    runtimeOwnerId: "user_owner", getOwnerId: () => "user_owner", onThreshold,
    env: { MATRIX_FLAGS: "all" }, now: () => new Date("2026-12-08T12:00:00Z"),
  }));
  const put = (body: unknown) => root.request("/api/ai/budgets?timeZone=UTC", {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { root, put, onThreshold };
}
const dollars = (n: number) => n * 1_000_000;
const caps = [
  { scope: "owner", scopeId: "owner", label: "All usage", capMicroUsd: dollars(100), onCap: "switch" },
  { scope: "project", scopeId: "matrix-os", label: "matrix-os", capMicroUsd: dollars(50), onCap: "pause" },
];

describe("budgets", () => {
  it("forecasts the month and fires 80% once, then 100% once", async () => {
    const days = Array.from({ length: 8 }, (_, i) => ({ day: `2026-12-0${i + 1}`, microUsd: dollars(11) }));
    const { root, put, onThreshold } = setup(days);
    const saved = BudgetsSchema.parse(await (await put({ budgets: caps, baseRevision: 0 })).json());
    expect(saved.spentMicroUsd).toBe(dollars(88));
    expect(saved.forecastMicroUsd).toBe(dollars(88 + 11 * 23));
    expect(saved.daily.at(-1)?.cumulativeMicroUsd).toBe(dollars(88));
    expect(saved.budgets[0]).toMatchObject({ spentMicroUsd: dollars(88), reached: [80] });
    expect(saved.budgets[1]).toMatchObject({ spentMicroUsd: null, reached: [] });
    await root.request("/api/ai/budgets?timeZone=UTC");
    expect(onThreshold).toHaveBeenCalledTimes(1);
    expect(onThreshold).toHaveBeenCalledWith({ scope: "owner", scopeId: "owner", period: "2026-12", threshold: 80 });
    days.push({ day: "2026-12-09", microUsd: dollars(20) });
    await root.request("/api/ai/budgets?timeZone=UTC");
    await root.request("/api/ai/budgets?timeZone=UTC");
    expect(onThreshold).toHaveBeenCalledTimes(2);
    expect(onThreshold).toHaveBeenLastCalledWith({ scope: "owner", scopeId: "owner", period: "2026-12", threshold: 100 });
  });

  it("uses the observed agent ID for its cap and fires its threshold once", async () => {
    const { root, put, onThreshold } = setup([{ day: "2026-12-08", microUsd: dollars(25) }], new Map([["codex", dollars(8)]]));
    const cap = { scope: "agent", scopeId: "codex", label: "My agent", capMicroUsd: dollars(10), onCap: "ask" };
    const saved = BudgetsSchema.parse(await (await put({ baseRevision: 0, budgets: [
      cap, { ...cap, scopeId: "ci-medic", label: "Codex" }, { ...cap, scope: "project" },
    ] })).json());
    expect(saved.budgets.map(b => b.spentMicroUsd)).toEqual([dollars(8), null, null]);
    expect(saved.budgets[0]?.reached).toEqual([80]);
    await root.request("/api/ai/budgets");
    expect(onThreshold.mock.calls).toEqual([[{ scope: "agent", scopeId: "codex", period: "2026-12", threshold: 80 }]]);
  });

  it("keeps an incomplete owner total and forecast unknown while a fully priced agent can reach its cap", async () => {
    const { put } = setup([{ day: "2026-12-08", microUsd: dollars(85) }], new Map([["claude", dollars(50)]]), true);
    const saved = BudgetsSchema.parse(await (await put({ baseRevision: 0, budgets: [
      caps[0], { ...caps[0], scope: "agent", scopeId: "claude", capMicroUsd: dollars(50) },
    ] })).json());
    expect(saved).toMatchObject({ spentMicroUsd: null, forecastMicroUsd: null, daily: [] });
    expect(saved.budgets[0]).toMatchObject({ spentMicroUsd: null, reached: [80] });
    expect(saved.budgets[1]).toMatchObject({ spentMicroUsd: dollars(50), reached: [80, 100] });
  });

  it("refuses a stale revision and shows no forecast without spend", async () => {
    const { put } = setup([]);
    const first = BudgetsSchema.parse(await (await put({ budgets: caps, baseRevision: 0 })).json());
    expect(first.forecastMicroUsd).toBeNull();
    expect(first.revision).toBe(1);
    expect((await put({ budgets: [], baseRevision: 0 })).status).toBe(409);
    expect((await put({ budgets: [], baseRevision: 1 })).status).toBe(200);
    expect((await put({ budgets: caps, baseRevision: 1 })).status).toBe(409);
  });

  it("still answers with unknown spend when usage cannot be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const root = new Hono();
    root.route("/", createBudgetRoutes({
      repository: async () => repository, readMonthDaily: async () => { throw new Error("scan failed"); },
      runtimeOwnerId: "user_owner", getOwnerId: () => "user_owner", env: { MATRIX_FLAGS: "all" },
    }));
    const body = BudgetsSchema.parse(await (await root.request("/api/ai/budgets")).json());
    expect(body.spentMicroUsd).toBeNull();
    expect(body.forecastMicroUsd).toBeNull();
    vi.restoreAllMocks();
  });
});
