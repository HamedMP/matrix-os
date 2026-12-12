import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootstrapPlatformCollaborationDatabase } from "../../../packages/platform/src/collaboration/database.js";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import type { TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { createTeamOrg, INVITE_SWEEP_INTERVAL_MS } from "../../../packages/platform/src/team/wiring.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

const org = "org_2sweep0000000000000000001";
const admin = "user_admin00000000000000000";
const DAY_MS = 86_400_000;

/** The Team sweeper as production runs it: `createTeamOrg({ startTimers: true })` and its interval (codex #4128 round 3). */
describe("Team sweeper (spec 2789 §11)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<TeamOrgDatabase>;
  let clock: Date;
  let composition: Awaited<ReturnType<typeof createTeamOrg>>;

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<TeamOrgDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    await bootstrapPlatformCollaborationDatabase(db as never);
    clock = new Date("2026-12-08T05:00:00.000Z");
    // Only the sweeper's interval is faked; database work and the shutdown deadline run on real time.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    composition = await createTeamOrg({ env: { MATRIX_FLAGS: "all" }, db, startTimers: true, resolveActor: async () => null, now: () => clock });
  });

  afterEach(async () => {
    await composition.shutdown();
    vi.useRealTimers();
    vi.restoreAllMocks();
    await destroyTestPlatformDb(fixture.db);
  });

  const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

  it("P1-8: a failed task is logged by name while the others stay tracked: no second tick overlaps them and shutdown waits for them", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let release!: () => void;
    const slow = vi.spyOn(composition.join!, "retryAwaitingUpstream")
      .mockImplementation(() => new Promise((resolve) => { release = () => resolve({ retried: 0, failed: 0 }); }));
    vi.spyOn(composition.invites!, "expireDue").mockRejectedValue(new TypeError("boom"));
    vi.advanceTimersByTime(INVITE_SWEEP_INTERVAL_MS);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith("[team] sweep task failed", "invite-expiry", "TypeError"));
    // The next interval arrives while the slow task of the first tick is still running.
    vi.advanceTimersByTime(INVITE_SWEEP_INTERVAL_MS);
    await pause(50);
    expect(slow).toHaveBeenCalledTimes(1);
    let closed = false;
    const closing = composition.shutdown().then(() => { closed = true; });
    await pause(100);
    expect(closed).toBe(false);
    release();
    await closing;
    expect(closed).toBe(true);
  });

  it("P2: the sweeper purges deleted teams after 30 days and audit entries after 400 days", async () => {
    const group = (name: string, deletedDaysAgo: number | null) => ({
      group_id: randomUUID(), organization_id: org, name, created_by: admin, created_at: new Date(clock.getTime() - 500 * DAY_MS),
      deleted_at: deletedDaysAgo === null ? null : new Date(clock.getTime() - deletedDaysAgo * DAY_MS),
    });
    await db.insertInto("organization_groups").values([group("Live", null), group("Deleted last month", 31), group("Deleted this month", 29)]).execute();
    const audit = (action: string, daysAgo: number) => ({
      organization_id: org, actor_kind: "person" as const, actor_id: admin, action, subject_ref: "x", detail: "{}", created_at: new Date(clock.getTime() - daysAgo * DAY_MS),
    });
    await db.insertInto("organization_audit").values([audit("team.group.created", 401), audit("team.group.renamed", 399)]).execute();
    vi.advanceTimersByTime(INVITE_SWEEP_INTERVAL_MS);
    await composition.shutdown(); // waits for the tick that just started
    expect((await db.selectFrom("organization_groups").select("name").orderBy("name").execute()).map((row) => row.name)).toEqual(["Deleted this month", "Live"]);
    expect((await db.selectFrom("organization_audit").select("action").execute()).map((row) => row.action)).toEqual(["team.group.renamed"]);
  });

  it("P2: each purge removes at most one bounded batch, oldest first", async () => {
    const { purgeTeamRetention } = await import("../../../packages/platform/src/team/retention.js");
    await db.insertInto("organization_audit").values([403, 402, 401, 10].map((daysAgo) => ({
      organization_id: org, actor_kind: "person" as const, actor_id: admin, action: `aged.${daysAgo}`, subject_ref: "x", detail: "{}", created_at: new Date(clock.getTime() - daysAgo * DAY_MS),
    }))).execute();
    await db.insertInto("organization_groups").values([33, 32, 31].map((daysAgo) => ({
      group_id: randomUUID(), organization_id: org, name: `Gone ${daysAgo}`, created_by: admin, created_at: new Date(clock.getTime() - 500 * DAY_MS), deleted_at: new Date(clock.getTime() - daysAgo * DAY_MS),
    }))).execute();
    expect(await purgeTeamRetention(db, { now: clock, limit: 2 })).toEqual({ groups: 2, audit: 2 });
    expect((await db.selectFrom("organization_audit").select("action").orderBy("created_at").execute()).map((row) => row.action)).toEqual(["aged.401", "aged.10"]);
    expect((await db.selectFrom("organization_groups").select("name").execute()).map((row) => row.name)).toEqual(["Gone 31"]);
    expect(await purgeTeamRetention(db, { now: clock, limit: 2 })).toEqual({ groups: 1, audit: 1 });
    expect(await purgeTeamRetention(db, { now: clock, limit: 2 })).toEqual({ groups: 0, audit: 0 });
  });
});
