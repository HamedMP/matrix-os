import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFleetRoutes, createFleetTracker, type FleetTracker } from "../../packages/guardian/src/fleet.js";
import { createPgliteGuardianDb, createPostgresGuardianDb, resetGuardianDb, type GuardianTestDb } from "./store-fixture.js";

const TOKEN = "s".repeat(40);
const at = (iso: string) => new Date(iso);

describe("fleet tracker (PGlite)", () => {
  let fixture: GuardianTestDb;
  let fleet: FleetTracker;
  beforeAll(async () => { fixture = await createPgliteGuardianDb(); });
  afterAll(async () => { await fixture?.destroy(); });
  beforeEach(async () => {
    await resetGuardianDb(fixture.db);
    fleet = createFleetTracker(fixture.db);
  });

  it("alerts once on the third distinct user in an hour and suppresses later per-user cases", async () => {
    const now = at("2026-12-03T10:15:00.000Z");
    expect(await fleet.recordFleetSignal("stall:provisioning", "user_1", now)).toEqual({ alert: false, suppressed: false, distinctUsers: 1 });
    expect(await fleet.recordFleetSignal("stall:provisioning", "user_1", now)).toEqual({ alert: false, suppressed: false, distinctUsers: 1 });
    expect(await fleet.recordFleetSignal("stall:provisioning", "user_2", now)).toEqual({ alert: false, suppressed: false, distinctUsers: 2 });
    expect(await fleet.recordFleetSignal("stall:provisioning", "user_3", now)).toEqual({ alert: true, suppressed: false, distinctUsers: 3 });
    await fleet.markPosted("stall:provisioning", now);
    expect(await fleet.recordFleetSignal("stall:provisioning", "user_4", now)).toEqual({ alert: false, suppressed: true, distinctUsers: 4 });
    expect((await fleet.recordFleetSignal("other_class", "user_4", now)).suppressed).toBe(false);
  });

  it("keeps suppressing across windows until acknowledged, without a second alert", async () => {
    for (const user of ["user_1", "user_2", "user_3"]) await fleet.recordFleetSignal("boom", user, at("2026-12-03T10:15:00.000Z"));
    await fleet.markPosted("boom", at("2026-12-03T10:15:00.000Z"));
    const nextHour = at("2026-12-03T11:05:00.000Z");
    for (const user of ["user_4", "user_5"]) await fleet.recordFleetSignal("boom", user, nextHour);
    expect(await fleet.recordFleetSignal("boom", "user_6", nextHour)).toEqual({ alert: false, suppressed: true, distinctUsers: 3 });
    expect(await fleet.ack("boom", nextHour)).toBe(2); // both windows, the second marked silently
    expect(await fleet.recordFleetSignal("boom", "user_7", nextHour)).toEqual({ alert: false, suppressed: false, distinctUsers: 4 });
    expect(await fleet.ack("boom", nextHour)).toBe(0);
  });

  it("stops suppressing 24 hours after an unacknowledged alert, so a later window alerts again", async () => {
    for (const user of ["user_1", "user_2", "user_3"]) await fleet.recordFleetSignal("boom", user, at("2026-12-03T10:15:00.000Z"));
    await fleet.markPosted("boom", at("2026-12-03T10:15:00.000Z"));
    const later = at("2026-12-04T09:30:00.000Z");
    for (const user of ["user_4", "user_5"]) await fleet.recordFleetSignal("boom", user, later);
    // Covered by the 10:15 alert: marked silently, still suppressed.
    expect(await fleet.recordFleetSignal("boom", "user_6", later)).toEqual({ alert: false, suppressed: true, distinctUsers: 3 });
    const expired = at("2026-12-04T10:20:00.000Z");
    for (const user of ["user_7", "user_8"]) {
      expect((await fleet.recordFleetSignal("boom", user, expired)).suppressed).toBe(false);
    }
    expect(await fleet.recordFleetSignal("boom", "user_9", expired)).toEqual({ alert: true, suppressed: false, distinctUsers: 3 });
  });

  it("suppresses nothing until Slack confirms the alert, and hands an unconfirmed alert to one retry", async () => {
    const now = at("2026-12-03T10:15:00.000Z");
    for (const user of ["user_1", "user_2", "user_3"]) await fleet.recordFleetSignal("boom", user, now);
    expect(await fleet.recordFleetSignal("boom", "user_4", now)).toEqual({ alert: false, suppressed: false, distinctUsers: 4 });
    expect(await fleet.claimUnposted(at("2026-12-03T10:16:00.000Z"))).toEqual([]); // the first post may still be in flight
    const retryAt = at("2026-12-03T10:20:00.000Z");
    expect(await fleet.claimUnposted(retryAt)).toEqual([{ errorClass: "boom", windowStart: at("2026-12-03T10:00:00.000Z"), count: 4 }]);
    expect(await fleet.claimUnposted(retryAt)).toEqual([]); // claimed: a concurrent sweep skips it
    await fleet.markPosted("boom", retryAt);
    expect((await fleet.recordFleetSignal("boom", "user_5", retryAt)).suppressed).toBe(true);
  });

  it("counts each window separately", async () => {
    await fleet.recordFleetSignal("boom", "user_1", at("2026-12-03T10:59:00.000Z"));
    await fleet.recordFleetSignal("boom", "user_2", at("2026-12-03T10:59:30.000Z"));
    expect(await fleet.recordFleetSignal("boom", "user_3", at("2026-12-03T11:00:01.000Z"))).toEqual({ alert: false, suppressed: false, distinctUsers: 1 });
  });

  it("prunes distinct-user rows older than two days", async () => {
    await fleet.recordFleetSignal("boom", "user_1", at("2026-12-01T10:00:00.000Z"));
    await fleet.recordFleetSignal("boom", "user_2", at("2026-12-03T12:00:00.000Z"));
    const rows = await fixture.db.selectFrom("guardian_fleet_users").select("clerk_user_id").execute();
    expect(rows.map(row => row.clerk_user_id)).toEqual(["user_2"]);
  });
});

describe("fleet ack route", () => {
  let acks: string[];
  const app = () => createFleetRoutes({
    serviceToken: TOKEN,
    fleet: { ack: async (errorClass: string) => { acks.push(errorClass); return 1; } },
  });
  beforeEach(() => { acks = []; });

  it("acknowledges with the service token", async () => {
    const response = await app().request("/fleet/stall:provisioning/ack", { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, acknowledged: 1 });
    expect(acks).toEqual(["stall:provisioning"]);
  });

  it("rejects a missing or wrong token", async () => {
    expect((await app().request("/fleet/boom/ack", { method: "POST" })).status).toBe(401);
    expect((await app().request("/fleet/boom/ack", { method: "POST", headers: { authorization: `Bearer ${"x".repeat(40)}` } })).status).toBe(401);
    expect((await app().request("/fleet/boom/ack", { method: "POST", headers: { authorization: "Bearer short" } })).status).toBe(401);
    expect(acks).toEqual([]);
  });

  it("rejects an invalid error class", async () => {
    const headers = { authorization: `Bearer ${TOKEN}` };
    expect((await app().request("/fleet/BOOM/ack", { method: "POST", headers })).status).toBe(400);
    expect((await app().request(`/fleet/${"a".repeat(81)}/ack`, { method: "POST", headers })).status).toBe(400);
    expect((await app().request("/fleet/_boom/ack", { method: "POST", headers })).status).toBe(400);
    expect(acks).toEqual([]);
  });

  it("limits the body to 1 KB", async () => {
    const response = await app().request("/fleet/boom/ack", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "text/plain" },
      body: "x".repeat(2048),
    });
    expect(response.status).toBe(413);
    expect(acks).toEqual([]);
  });
});

const postgresUrl = process.env.MATRIX_TEST_POSTGRES_URL;

describe.skipIf(!postgresUrl)("fleet tracker atomicity (real Postgres)", () => {
  let fixture: GuardianTestDb;
  beforeEach(async () => { fixture = await createPostgresGuardianDb(postgresUrl!); });
  afterEach(async () => { await fixture?.destroy(); });

  it("10 concurrent distinct users count 10 and alert exactly once", async () => {
    const fleet = createFleetTracker(fixture.db);
    const now = at("2026-12-03T10:15:00.000Z");
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => fleet.recordFleetSignal("boom", `user_${i}`, now)));
    expect(results.filter(result => result.alert)).toHaveLength(1);
    const row = await fixture.db.selectFrom("guardian_fleet_alerts").selectAll().executeTakeFirstOrThrow();
    expect(row.count).toBe(10);
  });

  it("concurrent signals from one user count once", async () => {
    const fleet = createFleetTracker(fixture.db);
    const now = at("2026-12-03T10:15:00.000Z");
    await Promise.all(Array.from({ length: 10 }, () => fleet.recordFleetSignal("boom", "user_1", now)));
    const row = await fixture.db.selectFrom("guardian_fleet_alerts").selectAll().executeTakeFirstOrThrow();
    expect(row.count).toBe(1);
  });
});
