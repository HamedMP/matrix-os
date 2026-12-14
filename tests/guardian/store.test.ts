import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGuardianStore, type GuardianStore } from "../../packages/guardian/src/db.js";
import { runGuardianMigrations } from "../../packages/guardian/src/migrations.js";
import { createPgliteGuardianDb, createPostgresGuardianDb, type GuardianTestDb } from "./store-fixture.js";

const caseInput = {
  clerkUserId: "user_abc123",
  dedupKey: "user_abc123:provisioning_stalled",
  ruleId: "provisioning_stalled",
  errorClass: "provisioning_timeout",
};

describe("guardian store (PGlite)", () => {
  let fixture: GuardianTestDb;
  let store: GuardianStore;
  beforeEach(async () => {
    fixture = await createPgliteGuardianDb();
    store = createGuardianStore(fixture.db);
  });
  afterEach(async () => { await fixture.destroy(); });

  it("runs migrations idempotently", async () => {
    await runGuardianMigrations(fixture.db);
    await expect(store.reserveSpend("2026-12-03", 1, 20)).resolves.toBe(true);
  });

  it("returns the existing case for a duplicate dedup key", async () => {
    const first = await store.upsertCase(caseInput);
    expect(first.created).toBe(true);
    expect(first.case.message_status).toBe("pending");
    const second = await store.upsertCase({ ...caseInput, ruleId: "different_rule", errorClass: "other" });
    expect(second.created).toBe(false);
    expect(second.case.id).toBe(first.case.id);
    expect(second.case.rule_id).toBe("provisioning_stalled");
    expect(await fixture.db.selectFrom("guardian_cases").selectAll().execute()).toHaveLength(1);
  });

  it("reserves spend within the daily cap and refuses a reservation that would exceed it", async () => {
    expect(await store.reserveSpend("2026-12-03", 12.5, 20)).toBe(true);
    expect(await store.reserveSpend("2026-12-03", 7.5, 20)).toBe(true);
    expect(await store.reserveSpend("2026-12-03", 0.01, 20)).toBe(false);
    expect(await spendOn("2026-12-03")).toBeCloseTo(20);
    expect(await store.reserveSpend("2026-12-04", 1, 20)).toBe(true);
  });

  it("refuses a first reservation larger than the cap without creating the day", async () => {
    expect(await store.reserveSpend("2026-12-03", 25, 20)).toBe(false);
    expect(await fixture.db.selectFrom("guardian_spend").selectAll().execute()).toHaveLength(0);
  });

  it("settles reservations to actual cost and never drops below zero", async () => {
    await store.reserveSpend("2026-12-03", 5, 20);
    expect(await store.settleSpend("2026-12-03", -3.25)).toBeCloseTo(1.75);
    expect(await store.settleSpend("2026-12-03", 0.5)).toBeCloseTo(2.25);
    expect(await store.settleSpend("2026-12-03", -100)).toBe(0);
    expect(await store.settleSpend("2026-12-05", -1)).toBe(0);
    expect(await store.reserveSpend("2026-12-03", 20, 20)).toBe(true);
  });

  it("rejects malformed days and invalid amounts", async () => {
    await expect(store.reserveSpend("2026-12-3", 1, 20)).rejects.toThrow(/day/);
    await expect(store.reserveSpend("2026-12-03", -1, 20)).rejects.toThrow(/usd/);
    await expect(store.reserveSpend("2026-12-03", Number.NaN, 20)).rejects.toThrow(/usd/);
    await expect(store.reserveSpend("2026-12-03", 1, Number.POSITIVE_INFINITY)).rejects.toThrow(/cap/);
    await expect(store.settleSpend("2026-12-03", Number.NaN)).rejects.toThrow(/delta/);
  });

  it("bounds memory notes at 8192 bytes, counting multibyte characters by their UTF-8 size", async () => {
    await store.saveMemory("user_a", "x".repeat(8192), null, 0);
    await store.saveMemory("user_a", "updated", "session-1", 0);
    const saved = await fixture.db.selectFrom("guardian_memory").selectAll().where("clerk_user_id", "=", "user_a").executeTakeFirstOrThrow();
    expect(saved).toMatchObject({ notes: "updated", session_id: "session-1" });
    // 2049 emoji = 2049 characters but 8196 UTF-8 bytes; 2731 CJK = 8193 bytes.
    const emoji = "\u{1F600}".repeat(2049);
    const cjk = "\u4E2D".repeat(2731);
    expect(emoji.length).toBeLessThan(8192);
    await expect(store.saveMemory("user_b", emoji, null, 0)).rejects.toThrow(/bytes/);
    await expect(store.saveMemory("user_b", cjk, null, 0)).rejects.toThrow(/bytes/);
    await expect(fixture.db.insertInto("guardian_memory").values({ clerk_user_id: "user_b", notes: emoji }).execute()).rejects.toThrow();
    await expect(fixture.db.insertInto("guardian_memory").values({ clerk_user_id: "user_c", notes: cjk }).execute()).rejects.toThrow();
  });

  it("reads back memory with its resume count, and an empty memory for an unknown user", async () => {
    await expect(store.getMemory("user_none")).resolves.toMatchObject({ notes: "", sessionId: null, resumeCount: 0 });
    await store.saveMemory("user_r", "notes", "sess-9", 3);
    await expect(store.getMemory("user_r")).resolves.toMatchObject({ notes: "notes", sessionId: "sess-9", resumeCount: 3 });
    await store.saveMemory("user_r", "fresh", "sess-10", 0);
    await expect(store.getMemory("user_r")).resolves.toMatchObject({ notes: "fresh", sessionId: "sess-10", resumeCount: 0 });
    await expect(store.saveMemory("user_r", "x", null, -1)).rejects.toThrow(/resume/);
    // A caller that omits the count must fail rather than silently reset it.
    await expect((store.saveMemory as (...args: unknown[]) => Promise<void>)("user_r", "x", null)).rejects.toThrow(/resume/);
    await expect(store.getMemory("user_r")).resolves.toMatchObject({ resumeCount: 0, notes: "fresh" });
  });

  async function spendOn(day: string): Promise<number> {
    const row = await fixture.db.selectFrom("guardian_spend").select("usd").where("day", "=", day).executeTakeFirstOrThrow();
    return Number(row.usd);
  }
});

const postgresUrl = process.env.MATRIX_TEST_POSTGRES_URL;

describe.skipIf(!postgresUrl)("guardian store atomicity (real Postgres)", () => {
  let fixture: GuardianTestDb;
  beforeEach(async () => { fixture = await createPostgresGuardianDb(postgresUrl!); });
  afterEach(async () => { await fixture?.destroy(); });

  it("40 concurrent reservations of 1.0 against a cap of 20 admit exactly 20", async () => {
    const store = createGuardianStore(fixture.db);
    const results = await Promise.all(Array.from({ length: 40 }, () => store.reserveSpend("2026-12-03", 1, 20)));
    expect(results.filter(Boolean)).toHaveLength(20);
    const row = await fixture.db.selectFrom("guardian_spend").selectAll().where("day", "=", "2026-12-03").executeTakeFirstOrThrow();
    expect(Number(row.usd)).toBe(20);
  });

  it("concurrent settlements lose no adjustment", async () => {
    const store = createGuardianStore(fixture.db);
    await store.reserveSpend("2026-12-03", 10, 20);
    await Promise.all(Array.from({ length: 20 }, (_, index) => store.settleSpend("2026-12-03", index % 2 ? 0.25 : -0.25)));
    expect(await store.settleSpend("2026-12-03", 0)).toBe(10);
  });

  it("concurrent case upserts with one dedup key create exactly one case", async () => {
    const store = createGuardianStore(fixture.db);
    const results = await Promise.all(Array.from({ length: 10 }, () => store.upsertCase(caseInput)));
    expect(results.filter(result => result.created)).toHaveLength(1);
    expect(new Set(results.map(result => result.case.id)).size).toBe(1);
  });

  it("concurrent memory saves from one read apply exactly once", async () => {
    const store = createGuardianStore(fixture.db);
    await store.saveMemory("user_m", "base", null, 0);
    const { version } = await store.getMemory("user_m");
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => store.saveMemory("user_m", `run ${i}`, null, 1, version)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await store.getMemory("user_m")).toMatchObject({ notes: `run ${results.indexOf(true)}`, resumeCount: 1 });
    // A first save (no row read: version null) also applies once.
    expect((await Promise.all(Array.from({ length: 10 }, () => store.saveMemory("user_n", "x", null, 0, null)))).filter(Boolean)).toHaveLength(1);
  });
});
