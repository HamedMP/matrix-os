import { randomUUID } from "node:crypto";
import pg from "pg";
import { sql } from "kysely";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNativePlatformFixtureManager } from "../native-platform-db-test-helper.js";
import { createTestPlatformDb as createPGliteDb } from "../platform-db-test-helper.js";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { migrateComputeNetwork } from "../../../packages/platform/src/compute-nodes/network-migration.js";
import { bindApprovedNetwork, bindProviderUser, claimNetworkKey, finishNetworkKey, retireNetworkBinding, nextNetworkCleanup } from "../../../packages/platform/src/compute-nodes/network-grants.js";

describe("approved compute enrollment network grants", () => {
  // PGlite owns one SQL session. Give each transaction exclusive use of it.
  // Native PostgreSQL retains independent pooled connections for the races.
  const fixtures = createNativePlatformFixtureManager({
    createPool: config => new pg.Pool({ ...config, max: 3 }),
    createFallback: () => createPGliteDb({ serializeTransactions: true }),
  });
  let db: PlatformDB;
  let at: Date;
  function approval(owner = "test_owner") {
    return { owner, nodeId: randomUUID(), enrollmentId: randomUUID(), revision: 1 };
  }
  beforeEach(async () => {
    ({ db } = await fixtures.createTestPlatformDb());
    await migrateComputeNetwork(db.executor);
    at = new Date();
  });
  afterEach(() => fixtures.drainClones(), 60_000);
  afterAll(() => fixtures.shutdown(), 120_000);

  it("only lets the approved owner, node and revision claim once under concurrent delivery", async () => {
    const binding = approval();
    expect(await claimNetworkKey(db, binding, at)).toMatchObject({ status: "denied" });
    await db.transaction(trx => bindApprovedNetwork(trx, binding));
    for (const change of [{ owner: "other_owner" }, { revision: 2 }, { enrollmentId: randomUUID() }]) {
      expect(await claimNetworkKey(db, { ...binding, ...change }, at)).toMatchObject({ status: "denied" });
    }
    const race = () => Promise.all([claimNetworkKey(db, binding, at), claimNetworkKey(db, binding, at)]);
    let claims: ReturnType<typeof race> | undefined;
    if (process.env.MATRIX_PLATFORM_FIXTURE_POSTGRES_URL) {
      try {
        await db.transaction(async trx => {
          await sql`SELECT 1 FROM compute_network_owners WHERE owner_id = ${binding.owner} FOR UPDATE`.execute(trx.executor);
          claims = race();
          // Both requests must be inside PostgreSQL while the third session holds the owner lock.
          await vi.waitFor(async () => {
            await sql`SELECT pg_stat_clear_snapshot()`.execute(trx.executor);
            const waits = await sql`SELECT pid FROM pg_stat_activity
              WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`.execute(trx.executor);
            expect(waits.rows).toHaveLength(2);
          }, { timeout: 1_500, interval: 25 });
        });
      } finally {
        await claims;
      }
    }
    const results = await (claims ?? race());
    expect(results.map(x => x.status).sort()).toEqual(["claimed", "limited"]);
  });
  it("counts reservations across different nodes of one owner and keeps other owners independent", async () => {
    const nodes = Array.from({ length: 6 }, () => approval());
    for (const row of nodes) await db.transaction(trx => bindApprovedNetwork(trx, row));
    const results = await Promise.all(nodes.map(row => claimNetworkKey(db, row, at)));
    expect(results.filter(x => x.status === "claimed")).toHaveLength(5);
    const other = approval("another_owner");
    await db.transaction(trx => bindApprovedNetwork(trx, other));
    expect(await claimNetworkKey(db, other, at)).toMatchObject({ status: "claimed" });
  });
  it("rechecks an expired key before a single replacement and retains both records for removal", async () => {
    const binding = approval();
    await db.transaction(trx => bindApprovedNetwork(trx, binding));
    const first = await claimNetworkKey(db, binding, at);
    if (first.status !== "claimed") throw Error("missing fixture grant");
    await bindProviderUser(db, binding.owner, "17");
    expect(await finishNetworkKey(db, first.attemptId, "17", "31", at)).toBe(true);
    const later = new Date(at.getTime() + 180_000);
    expect(await claimNetworkKey(db, binding, later)).toMatchObject({ status: "verify", keyId: "31", userId: "17" });
    const claims = await Promise.all([0, 1].map(() => claimNetworkKey(db, binding, later, first.attemptId)));
    expect(claims.map(claim => claim.status).sort()).toEqual(["claimed", "limited"]);
    await db.transaction(trx => retireNetworkBinding(trx, binding));
    expect(await nextNetworkCleanup(db, later)).toMatchObject({ keyId: "31" });
  });

  it("queues a key that finishes after removal and preserves the sibling", async () => {
    const binding = approval();
    const sibling = approval();
    await db.transaction(async trx => { await bindApprovedNetwork(trx, binding); await bindApprovedNetwork(trx, sibling); });
    const claim = await claimNetworkKey(db, binding, at);
    if (claim.status !== "claimed") throw Error("missing fixture grant");
    await bindProviderUser(db, binding.owner, "17");
    await db.transaction(trx => retireNetworkBinding(trx, binding));
    expect(await finishNetworkKey(db, claim.attemptId, "17", "31", at)).toBe(false);
    expect(await nextNetworkCleanup(db, new Date())).toMatchObject({ attemptId: claim.attemptId, userId: "17", keyId: "31" });
    expect(await claimNetworkKey(db, binding, at)).toMatchObject({ status: "denied" });
    expect(await claimNetworkKey(db, sibling, at)).toMatchObject({ status: "claimed" });
  });
});
