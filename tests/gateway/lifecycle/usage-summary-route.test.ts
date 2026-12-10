import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createUsageSummaryRoutes, SUMMARY_CACHE_MAX } from "../../../packages/gateway/src/ai-usage/summary-route.js";
import { createHistoryReports, UsageStatusSummarySchema } from "@matrix-os/contracts/ai-usage";

// Spec 2792 LC-17 (E1). User outcome: the status bar shows today's spend from
// the computer's own usage, hidden before any run. Faults caught: another
// user reading the owner's spend, a rescan on every poll, an unbounded cache,
// timers left running after shutdown, and the route answering with flags off.
const NOW = new Date("2026-12-08T12:00:00.000Z");
const ON = { MATRIX_FLAGS: "all" };
function event(id: string, input: number, at = NOW) {
  return { id, session: `s-${id}`, agent: "claude" as const, model: "claude-opus-5", timestamp: at.toISOString(), input, cachedInput: 0, cacheWrite: 0, output: 0 };
}

const created: Array<{ close(): void }> = [];
afterEach(() => { for (const routes of created.splice(0)) routes.close(); });

function setup(events: unknown[], overrides: Partial<Parameters<typeof createUsageSummaryRoutes>[0]> = {}) {
  const scan = vi.fn(async () => ({ version: 1, events, issues: 0 }));
  const summary = createUsageSummaryRoutes({
    homePath: "/home/matrix/home", runtimeOwnerId: "user_owner",
    getOwnerId: (c) => c.req.header("x-owner") ?? null,
    scan: scan as never, env: ON, now: () => NOW, ...overrides,
  });
  created.push(summary);
  const app = new Hono();
  app.route("/", summary.routes);
  const get = (query = "?timeZone=UTC", owner = "user_owner") =>
    app.request(`/api/ai-usage/summary${query}`, { headers: { "x-owner": owner } });
  return { summary, scan, get };
}

describe("GET /api/ai-usage/summary", () => {
  it("reports today and 30 days in micro-USD, and stays hidden before any run", async () => {
    const used = setup([event("a", 100_000), event("b", 100_000, new Date("2026-12-01T12:00:00Z"))]);
    const res = await used.get();
    expect(res.status).toBe(200);
    const body = UsageStatusSummarySchema.parse(await res.json());
    expect(body.empty).toBe(false);
    expect(body.todayMicroUsd).toBe(500_000);
    expect(body.last30MicroUsd).toBe(1_000_000);
    expect(body.byHarness).toEqual([{ harness: "claude", todayMicroUsd: 500_000, todayTokens: 100_000 }]);
    const none = setup([]);
    expect(UsageStatusSummarySchema.parse(await (await none.get()).json()).empty).toBe(true);
  });

  it("shows the same daily harness totals for indexed history and raw events", async () => {
    const yesterday = new Date("2026-12-07T12:00:00Z");
    const events = [
      event("previous", 180_000, yesterday),
      event("today", 100_000),
      { ...event("unpriced", 12), agent: "codex" as const, model: "fixture-unknown" },
    ];
    const reports = createHistoryReports(yesterday.toISOString(), "UTC", NOW);
    for (const entry of events) reports.push(entry);
    const history = {
      reports: reports.finish(),
      coverage: { machines: [], files: 1, bytes: 100, indexedBytes: 100, oldest: yesterday.toISOString(),
        newest: NOW.toISOString(), issues: 0, failedRoots: 0, indexedAt: NOW.toISOString() },
    };
    const indexed = setup([], { history: { read: async () => ({ version: 1, events: [], issues: 0, history }) } });
    const raw = UsageStatusSummarySchema.parse(await (await setup(events).get()).json());
    const summary = UsageStatusSummarySchema.parse(await (await indexed.get()).json());
    expect(raw.byHarness).toHaveLength(2);
    expect(summary.byHarness).toEqual(raw.byHarness);
    expect(summary.todayMicroUsd).toBe(500_000);
    expect(summary.last30MicroUsd).toBe(1_400_000);
  });

  it("keeps the first local day on the 31st and attributes only priced native agent usage", async () => {
    const at = new Date("2026-12-31T12:00:00Z");
    const zone = "America/Los_Angeles";
    const baseline = (id: string, timestamp: string) => event(id, 100_000, new Date(timestamp));
    const events = [
      baseline("previous-month", "2026-12-01T04:00:00Z"),
      baseline("dec-first", "2026-12-01T09:00:00Z"),
      { ...baseline("codex-paid", "2026-12-31T01:00:00Z"), agent: "codex" as const, model: "gpt-5.4" },
      { ...baseline("codex-unpriced", "2026-12-31T10:00:00Z"), agent: "codex" as const, model: "unknown-model" },
    ];
    const builder = createHistoryReports(events[0]!.timestamp, zone, at);
    events.forEach(e => builder.push(e));
    const history = { reports: builder.finish(), timeZone: zone, coverage: { machines: [], files: 1, bytes: 42, indexedBytes: 42,
      oldest: events[0]!.timestamp, newest: at.toISOString(), issues: 0, failedRoots: 0, indexedAt: at.toISOString() } };
    const raw = await setup(events, { now: () => at }).summary.readMonthDaily(zone);
    const indexed = await setup([], { now: () => at, history: { read: async () => ({ version: 1, events: [], history }) } }).summary.readMonthDaily(zone);
    expect(indexed.hasUnpriced).toBe(true);
    expect(raw.hasUnpriced).toBe(true);
    expect(indexed.daily).toEqual(raw.daily);
    expect(indexed.daily[0]).toEqual({ day: "2026-12-01", microUsd: 500_000 });
    expect(indexed.agentSpend).toEqual(new Map([["claude", 500_000]]));
    expect(raw.agentSpend).toEqual(indexed.agentSpend);
  });

  it("refuses other users, bad queries and a closed flag", async () => {
    const { get } = setup([]);
    expect((await get("?timeZone=UTC", "user_other")).status).toBe(403);
    expect((await get("?timeZone=Not/AZone")).status).toBe(400);
    expect((await get("?timeZone=UTC&extra=1")).status).toBe(400);
    expect((await setup([], { env: {} }).get()).status).toBe(503);
  });

  it("serves repeat polls from the cache and keeps it bounded", async () => {
    const { scan, get, summary } = setup([event("a", 1_000)]);
    await get();
    await get();
    expect(scan).toHaveBeenCalledTimes(1);
    const zones = Intl.supportedValuesOf("timeZone").slice(0, SUMMARY_CACHE_MAX + 10);
    for (const zone of zones) await get(`?timeZone=${encodeURIComponent(zone)}`);
    expect(summary.cacheSize()).toBeLessThanOrEqual(SUMMARY_CACHE_MAX);
    summary.close();
    expect(summary.cacheSize()).toBe(0);
  });

  it("answers 503, never a raw error, when the scan fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { get } = setup([], { scan: (async () => { throw new Error("EACCES /home/matrix/secret"); }) as never });
    const res = await get();
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("secret");
    vi.restoreAllMocks();
  });
});
