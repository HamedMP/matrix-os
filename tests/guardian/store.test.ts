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
    await expect(store.canSpend("2026-12-03", 20)).resolves.toBe(true);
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

  it("accumulates spend per day and blocks once the cap is reached", async () => {
    expect(await store.addSpend("2026-12-03", 12.5)).toBeCloseTo(12.5);
    expect(await store.canSpend("2026-12-03", 20)).toBe(true);
    expect(await store.addSpend("2026-12-03", 7.5)).toBeCloseTo(20);
    expect(await store.canSpend("2026-12-03", 20)).toBe(false);
    expect(await store.canSpend("2026-12-04", 20)).toBe(true);
  });

  it("rejects malformed days and negative or non-finite spend", async () => {
    await expect(store.addSpend("2026-12-3", 1)).rejects.toThrow(/day/);
    await expect(store.addSpend("2026-12-03", -1)).rejects.toThrow(/usd/);
    await expect(store.addSpend("2026-12-03", Number.NaN)).rejects.toThrow(/usd/);
  });

  it("bounds memory notes at 8192 characters", async () => {
    await fixture.db.insertInto("guardian_memory").values({ clerk_user_id: "user_a", notes: "x".repeat(8192) }).execute();
    await expect(fixture.db.insertInto("guardian_memory").values({ clerk_user_id: "user_b", notes: "x".repeat(8193) }).execute()).rejects.toThrow();
  });
});

const postgresUrl = process.env.MATRIX_TEST_POSTGRES_URL;

describe.skipIf(!postgresUrl)("guardian store atomicity (real Postgres)", () => {
  let fixture: GuardianTestDb;
  beforeEach(async () => { fixture = await createPostgresGuardianDb(postgresUrl!); });
  afterEach(async () => { await fixture?.destroy(); });

  it("addSpend loses no increment under concurrent writers", async () => {
    const store = createGuardianStore(fixture.db);
    await Promise.all(Array.from({ length: 40 }, () => store.addSpend("2026-12-03", 0.25)));
    const row = await fixture.db.selectFrom("guardian_spend").selectAll().where("day", "=", "2026-12-03").executeTakeFirstOrThrow();
    expect(Number(row.usd)).toBeCloseTo(10);
    expect(await store.canSpend("2026-12-03", 10)).toBe(false);
  });

  it("concurrent case upserts with one dedup key create exactly one case", async () => {
    const store = createGuardianStore(fixture.db);
    const results = await Promise.all(Array.from({ length: 10 }, () => store.upsertCase(caseInput)));
    expect(results.filter(result => result.created)).toHaveLength(1);
    expect(new Set(results.map(result => result.case.id)).size).toBe(1);
  });
});
