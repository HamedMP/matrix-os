import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UsageEvent } from "@matrix-os/contracts/ai-usage";
import { createTestPGlite } from "../../../helpers/pglite-test-helper.js";
import { UsageHistoryRepository } from "../../../../packages/gateway/src/ai-usage/history-repository.js";
import { createFactoryGithubApi, createFactoryGithubTokens } from "../../../../packages/gateway/src/factory/runner/github-api.js";
import {
  costBasisFor, createStageUsageMeter, createUsageHistoryWindow, readReportedUsage, saveReportedUsage, summarizeUsage,
} from "../../../../packages/gateway/src/factory/runner/usage.js";
describe("factory GitHub tokens", () => {
  it("mints one-repo tokens through the platform with the runtime headers and a 10 s timeout, and caches them", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    let now = Date.parse("2026-11-29T10:00:00Z");
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Response.json({ token: `ghs_${calls.length}`, expiresAt: new Date(now + 3_600_000).toISOString(), botLogin: "matrix-factory[bot]" });
    }) as unknown as typeof fetch;
    const tokens = createFactoryGithubTokens({
      source: { kind: "platform", platformUrl: "https://platform.test", runtimeToken: "rt_secret", machineId: "m_1", slot: "ada" }, fetchImpl, now: () => now,
    });
    expect(await tokens.get("acme/demo", "push")).toMatchObject({ token: "ghs_1", botLogin: "matrix-factory[bot]" });
    expect(await tokens.get("acme/demo", "push")).toMatchObject({ token: "ghs_1" });
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe("https://platform.test/internal/factory/github-token");
    expect(init.headers).toMatchObject({ authorization: "Bearer rt_secret", "x-matrix-machine-id": "m_1", "x-matrix-runtime-slot": "ada" });
    expect(JSON.parse(String(init.body))).toEqual({ repo: "acme/demo", purpose: "push" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.redirect).toBe("error");
    // Re-minted inside the 5-minute expiry margin.
    now += 56 * 60_000;
    expect(await tokens.get("acme/demo", "push")).toMatchObject({ token: "ghs_2" });
  });
  it("bounds the cache at 64 tokens and maps failures to github_unavailable", async () => {
    let count = 0;
    const tokens = createFactoryGithubTokens({
      source: { kind: "platform", platformUrl: "https://platform.test", runtimeToken: "t", machineId: "m", slot: "ada" },
      fetchImpl: (async () => { count += 1; return Response.json({ token: `t${count}`, expiresAt: "2099-01-01T00:00:00Z", botLogin: "b" }); }) as unknown as typeof fetch,
    });
    for (let index = 0; index < 70; index += 1) await tokens.get(`acme/r${index}`, "read");
    await tokens.get("acme/r0", "read");
    expect(count).toBe(71);
    const failing = createFactoryGithubTokens({
      source: { kind: "platform", platformUrl: "https://platform.test", runtimeToken: "t", machineId: "m", slot: "ada" },
      fetchImpl: (async () => new Response("provider says: secret detail", { status: 502 })) as unknown as typeof fetch, log: () => undefined,
    });
    await expect(failing.get("acme/demo", "read")).rejects.toMatchObject({ code: "github_unavailable" });
    const dev = createFactoryGithubTokens({ source: { kind: "dev", token: "ghp_dev" } });
    expect((await dev.get("acme/demo", "push")).token).toBe("ghp_dev");
  });
  it("calls the GitHub API with a timeout and never surfaces GitHub's messages", async () => {
    const seen: RequestInit[] = [];
    const api = createFactoryGithubApi({
      apiBase: "https://api.github.test", log: () => undefined,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        seen.push(init);
        return Response.json({ message: "Validation Failed: secret" }, { status: 422 });
      }) as unknown as typeof fetch,
    });
    const error = await api.openPull("acme/demo", { title: "feat: x", body: "", head: "b", base: "main" }, "tok").catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "github_unavailable" });
    expect(String((error as Error).message)).not.toContain("secret");
    expect(seen[0]!.signal).toBeInstanceOf(AbortSignal);
  });
});

const event = (id: string, timestamp: string, overrides: Partial<UsageEvent> = {}): UsageEvent => ({
  id, session: "s1", agent: "claude", model: "claude-opus-5", timestamp, input: 1000, cachedInput: 100, cacheWrite: 10, cacheWrite5m: 10, output: 200, ...overrides,
});
describe("factory usage", () => {
  it("picks the cost basis from the access source and harness", () => {
    expect(costBasisFor("matrix_ai", "claude")).toBe("estimated");
    expect(costBasisFor("own_login", "codex")).toBe("api_equivalent");
    expect(costBasisFor("own_login", "pi")).toBe("unknown");
    expect(summarizeUsage([event("a", "2026-11-29T10:00:00Z", { model: "nobody-knows" })], "api_equivalent").costBasis).toBe("unknown");
  });
  describe("history window", () => {
    let db: Kysely<any>;
    beforeEach(async () => {
      db = new Kysely<any>({ dialect: (await createTestPGlite()).dialect });
      const history = new UsageHistoryRepository(db);
      await history.bootstrap();
      await db.insertInto("ai_usage_sources").values([{ owner_id: "owner", source_id: "src", machine: "Matrix computer", checkpoint: "{}", status: "ok" },
        { owner_id: "owner", source_id: "imported", machine: "ada-laptop", checkpoint: "{}", status: "ok" }]).execute();
      // Usage imported from the owner's other machine in the same window is not this stage's.
      await db.insertInto("ai_usage_observations").values({ owner_id: "owner", source_id: "imported", event_id: "laptop", event: JSON.stringify(event("laptop", "2026-11-29T10:00:45.000Z")) }).execute();
      const rows = [event("before", "2026-11-29T09:59:59.000Z"), event("in1", "2026-11-29T10:00:30.000Z"), event("in2", "2026-11-29T10:01:30.000Z"), event("after", "2026-11-29T10:10:00.000Z")];
      for (const row of rows) {
        await db.insertInto("ai_usage_observations").values({ owner_id: "owner", source_id: "src", event_id: row.id, event: JSON.stringify(row) }).execute();
      }
      // Another owner's usage in the same window is never charged.
      await db.insertInto("ai_usage_sources").values({ owner_id: "other", source_id: "src", machine: "ada", checkpoint: "{}", status: "ok" }).execute();
      await db.insertInto("ai_usage_observations").values({ owner_id: "other", source_id: "src", event_id: "x", event: JSON.stringify(event("x", "2026-11-29T10:00:40.000Z")) }).execute();
    });
    afterEach(async () => { await db.destroy(); });
    // Fault detected: Codex response and cumulative records covering the same tokens were both charged to the stage.
    it("removes the overlap between Codex response and cumulative records like the usage history", async () => {
      const codex = (id: string, timestamp: string, sourceKind: "response" | "cumulative", tokens: { input: number; output: number }) => ({
        ...event(id, timestamp, { session: "cx", agent: "codex", model: "gpt-5", input: tokens.input, cachedInput: 0, cacheWrite: 0, cacheWrite5m: 0, output: tokens.output }),
        sourceKind, cumulative: { input: tokens.input, cached: 0, output: tokens.output },
      });
      const rows = [
        codex("cx-response", "2026-11-29T10:00:40.000Z", "response", { input: 500, output: 50 }),
        codex("cx-cumulative", "2026-11-29T10:00:41.000Z", "cumulative", { input: 500, output: 50 }),
      ];
      for (const row of rows) {
        await db.insertInto("ai_usage_observations").values({ owner_id: "owner", source_id: "src", event_id: row.id, event: JSON.stringify(row) }).execute();
      }
      const charged = await new UsageHistoryRepository(db).withSnapshot(async (repo) => {
        const seen: UsageEvent[] = [];
        await repo.visitEvents("owner", (visited) => { if (visited.agent === "codex") seen.push(visited); });
        return seen;
      });
      const source = createUsageHistoryWindow({ db, ownerId: "owner" });
      const windowed = (await source.between(new Date("2026-11-29T10:00:00Z"), new Date("2026-11-29T10:05:00Z"))).filter((row) => row.agent === "codex");
      expect(summarizeUsage(windowed, "api_equivalent").inputTokens).toBe(summarizeUsage(charged, "api_equivalent").inputTokens);
      expect(summarizeUsage(windowed, "api_equivalent").outputTokens).toBe(50);
    });
    it("charges a stage the usage inside its window and reports deltas", async () => {
      const source = createUsageHistoryWindow({ db, ownerId: "owner" });
      expect((await source.between(new Date("2026-11-29T10:00:00Z"), new Date("2026-11-29T10:05:00Z"))).map((row) => row.id).sort()).toEqual(["in1", "in2"]);
      const meter = createStageUsageMeter({ source, startedAt: new Date("2026-11-29T10:00:00Z"), accessSource: "own_login", harness: "claude" });
      const first = await meter.sample(new Date("2026-11-29T10:01:00Z"));
      expect(first.delta).toMatchObject({ inputTokens: 1000, outputTokens: 200, cacheReadTokens: 100, cacheWriteTokens: 10, costBasis: "api_equivalent" });
      const second = await meter.sample(new Date("2026-11-29T10:05:00Z"));
      expect(second.delta).toMatchObject({ inputTokens: 1000, outputTokens: 200 });
      expect(second.total.inputTokens).toBe(2000);
      expect((await meter.sample(new Date("2026-11-29T10:06:00Z"))).delta).toBeNull();
    });
    it("compares timestamps as instants, not text, so offsets and fractions inside the window count", async () => {
      // 11:02+01:00 (10:02Z) and 10:04:59.5Z are inside; 10:03-02:00 is 12:03Z, outside though inside as text.
      for (const row of [event("offset", "2026-11-29T11:02:00+01:00"), event("frac", "2026-11-29T10:04:59.5Z"), event("late", "2026-11-29T10:03:00-02:00")]) await db.insertInto("ai_usage_observations").values({ owner_id: "owner", source_id: "src", event_id: row.id, event: JSON.stringify(row) }).execute();
      expect((await createUsageHistoryWindow({ db, ownerId: "owner" }).between(new Date("2026-11-29T10:00:00Z"), new Date("2026-11-29T10:05:00Z"))).map((row) => row.id).sort()).toEqual(["frac", "in1", "in2", "offset"]);
    });
  });
  describe("stage meter baseline", () => {
    const fixed = { between: async () => [event("a", "2026-11-29T10:00:30Z"), event("b", "2026-11-29T10:01:30Z")] };
    const opts = { source: fixed, startedAt: new Date("2026-11-29T10:00:00Z"), accessSource: "own_login" as const, harness: "claude" as const };

    it("keeps the baseline when the usage event could not be queued, so the delta is sent again", async () => {
      const meter = createStageUsageMeter(opts);
      await expect(meter.sample(new Date("2026-11-29T10:05:00Z"), async () => { throw new Error("db down"); })).rejects.toThrow("db down");
      const sent: number[] = [];
      await meter.sample(new Date("2026-11-29T10:06:00Z"), async (delta) => { sent.push(delta.inputTokens); });
      expect(sent).toEqual([2000]);
      expect((await meter.sample(new Date("2026-11-29T10:07:00Z"), async (delta) => { sent.push(delta.inputTokens); })).delta).toBeNull();
      expect(sent).toEqual([2000]);
    });

    // Fault: a history rebuild that briefly hid records lowered the baseline, so restored records were charged twice.
    it("never lowers the baseline when a history rebuild briefly hides records", async () => {
      const all = [event("a", "2026-11-29T10:00:30Z"), event("b", "2026-11-29T10:01:30Z")];
      let rows = all;
      const meter = createStageUsageMeter({ ...opts, source: { between: async () => rows } });
      const sent: { tokens: number; usd: number }[] = [];
      const report = async (delta: { inputTokens: number; costUsd: number }) => { sent.push({ tokens: delta.inputTokens, usd: delta.costUsd }); };
      await meter.sample(new Date("2026-11-29T10:02:00Z"), report);
      rows = all.slice(0, 1);
      expect((await meter.sample(new Date("2026-11-29T10:03:00Z"), report)).delta).toBeNull();
      rows = all;
      expect((await meter.sample(new Date("2026-11-29T10:04:00Z"), report)).delta).toBeNull();
      expect(sent.map((s) => s.tokens)).toEqual([2000]);
      rows = [...all, event("c", "2026-11-29T10:04:30Z")];
      const last = await meter.sample(new Date("2026-11-29T10:05:00Z"), report);
      expect(last.delta?.inputTokens).toBe(1000);
      expect(last.total.inputTokens).toBe(3000);
      expect(sent.reduce((sum, s) => sum + s.usd, 0)).toBeCloseTo(last.total.costUsd, 6);
    });
    it("a reattached stage starts from the saved baseline and does not report earlier usage again", async () => {
      const dir = await mkdtemp(join(tmpdir(), "factory-usage-"));
      try {
        expect(await readReportedUsage(dir)).toBeNull();
        const first = createStageUsageMeter(opts);
        await first.sample(new Date("2026-11-29T10:05:00Z"), async (_delta, total) => { await saveReportedUsage(dir, total); });
        const reattached = createStageUsageMeter({ ...opts, reported: await readReportedUsage(dir) });
        expect((await reattached.sample(new Date("2026-11-29T10:06:00Z"))).delta).toBeNull();
        await writeFile(join(dir, "usage-reported.json"), "{not json");
        expect(await readReportedUsage(dir)).toBeNull();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });
});
