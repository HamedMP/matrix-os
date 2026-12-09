import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestPlatformDb, destroyTestPlatformDb } from "../native-platform-db-test-helper.js";
import type { PlatformDB } from "../../../packages/platform/src/db.js";
import { migrateComputeNetwork } from "../../../packages/platform/src/compute-nodes/network-migration.js";
import { bindApprovedNetwork, bindProviderUser, claimNetworkKey, finishNetworkKey, retireNetworkBinding, nextNetworkCleanup } from "../../../packages/platform/src/compute-nodes/network-grants.js";

describe("approved compute enrollment network grants", () => {
  let db: PlatformDB;
  const at = new Date("2026-12-09T12:00:00Z");
  function approval(owner = "test_owner") {
    return { owner, nodeId: randomUUID(), enrollmentId: randomUUID(), revision: 1 };
  }
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await migrateComputeNetwork(db.executor);
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  it("only lets the approved owner, node and revision claim once under concurrent delivery", async () => {
    const binding = approval();
    expect(await claimNetworkKey(db, binding, at)).toMatchObject({ status: "denied" });
    await db.transaction(trx => bindApprovedNetwork(trx, binding));
    for (const change of [{ owner: "other_owner" }, { revision: 2 }, { enrollmentId: randomUUID() }]) {
      expect(await claimNetworkKey(db, { ...binding, ...change }, at)).toMatchObject({ status: "denied" });
    }
    const results = await Promise.all([claimNetworkKey(db, binding, at), claimNetworkKey(db, binding, at)]);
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
    expect(await nextNetworkCleanup(db, at)).toMatchObject({ attemptId: claim.attemptId, userId: "17", keyId: "31" });
    expect(await claimNetworkKey(db, binding, at)).toMatchObject({ status: "denied" });
    expect(await claimNetworkKey(db, sibling, at)).toMatchObject({ status: "claimed" });
  });
});
