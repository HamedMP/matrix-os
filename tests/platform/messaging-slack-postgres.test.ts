/**
 * Spec 2795 B1 races on real PostgreSQL (independent pool connections).
 * Faults: two admins both "winning" a first write (R-X2); more than three held
 * messages per Slack user when holds race (R-S2 cap enforced in the insert).
 */
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRealCollaborationTestDatabase } from "../gateway/collaboration-test-support.js";
import { migrateMessagingV2 } from "../../packages/platform/src/database/migrations/messaging-v2.js";
import { SlackRouteSettingsRepository, type SlackMessagingV2Database } from "../../packages/platform/src/slack/route-settings.js";
import { loadMessagingPayloadKeys, SlackReplayStore } from "../../packages/platform/src/slack/replay.js";
import { SlackSpendRepository } from "../../packages/platform/src/slack/spend.js";
import { bootstrapSlackDatabase } from "../../packages/platform/src/slack/database.js";
import { SlackRepository } from "../../packages/platform/src/slack/repository.js";

const url = process.env.MATRIX_TEST_POSTGRES_URL;
const routes = { dm: true, bound: true, unbound: false, rabbit: false };

describe.skipIf(!url)("messaging v2 Slack races on PostgreSQL", () => {
  let db: Kysely<SlackMessagingV2Database>;
  let destroy: () => Promise<void>;
  beforeEach(async () => {
    const fixture = await createRealCollaborationTestDatabase();
    db = fixture.db as unknown as Kysely<SlackMessagingV2Database>; destroy = fixture.destroy;
    await migrateMessagingV2(db as never);
  });
  afterEach(async () => { await destroy(); });

  it("lets exactly one of two concurrent writers win each revision", async () => {
    const repo = new SlackRouteSettingsRepository(db);
    const first = await Promise.all([repo.update("A1", "T1", { routes, connectDm: true, baseRevision: 0 }, "a"),
      repo.update("A1", "T1", { routes: { ...routes, dm: false }, connectDm: true, baseRevision: 0 }, "b")]);
    expect(first.map((r) => r.status).sort()).toEqual(["conflict", "ok"]);
    const second = await Promise.all([repo.update("A1", "T1", { routes, connectDm: false, baseRevision: 1 }, "a"),
      repo.update("A1", "T1", { routes, connectDm: true, baseRevision: 1 }, "b")]);
    expect(second.map((r) => r.status).sort()).toEqual(["conflict", "ok"]);
    expect((await repo.get("A1", "T1")).revision).toBe(2);
  });

  it("holds at most three messages per user when twelve holds race", async () => {
    const store = new SlackReplayStore(db, loadMessagingPayloadKeys({}, Buffer.alloc(32, 7).toString("base64")));
    const base = { appId: "A1", teamId: "T1", userId: "U1", channelId: "D1", kind: "direct_message" as const, text: "hi" };
    const outcomes = await Promise.all(Array.from({ length: 12 }, (_, i) => store.hold({ ...base, eventId: `EvR${i}`, ts: `${i + 1}.0` })));
    expect(outcomes.filter((o) => o === "held")).toHaveLength(3);
  });

  it("replays held messages across Slack payload key rotation, including legacy key IDs", async () => {
    const fallback = Buffer.alloc(32, 7).toString("base64");
    const previous = Buffer.alloc(32, 8).toString("base64");
    const current = Buffer.alloc(32, 9).toString("base64");
    const before = new SlackReplayStore(db, [{ id: "old-custom", key: Buffer.from(previous, "base64") }]);
    const event = { appId: "A1", teamId: "T1", userId: "U1", channelId: "D1", kind: "direct_message" as const, text: "held before rotation", eventId: "EvOld", ts: "1.0" };
    await before.hold(event);
    const after = new SlackReplayStore(db, loadMessagingPayloadKeys({ MESSAGING_PAYLOAD_KEY: current, MESSAGING_PAYLOAD_KEY_PREVIOUS: previous }, fallback));
    const newer = { ...event, eventId: "EvNew", text: "held after rotation", ts: "2.0" };
    await after.hold(newer);
    expect((await after.claim("A1", "T1", "U1")).map((row) => row.event)).toEqual([event, newer]);
  });

  it("leases each held message to exactly one of eight racing replay workers and deletes nothing up front (codex P0-3)", async () => {
    const store = new SlackReplayStore(db, loadMessagingPayloadKeys({}, Buffer.alloc(32, 7).toString("base64")));
    const base = { appId: "A1", teamId: "T1", userId: "U1", channelId: "D1", kind: "direct_message" as const, text: "hi" };
    for (let i = 0; i < 3; i++) await store.hold({ ...base, eventId: `EvL${i}`, ts: `${i + 1}.0` });
    const claimed = (await Promise.all(Array.from({ length: 8 }, () => store.claim("A1", "T1", "U1")))).flat();
    expect(claimed.map((message) => message.event.eventId).sort()).toEqual(["EvL0", "EvL1", "EvL2"]);
    // A crash here loses nothing: every row is still stored.
    expect(await db.selectFrom("slack_pending_replays").select("event_id").execute()).toHaveLength(3);
    // Racing settlements: each row is deleted once; a released row goes back to exactly one next worker.
    const [done, back, ...rest] = claimed;
    expect((await Promise.all([store.complete(done!), store.complete(done!)])).sort()).toEqual([false, true]);
    await store.release(back!);
    const again = (await Promise.all(Array.from({ length: 8 }, () => store.claim("A1", "T1", "U1")))).flat();
    expect(again.map((message) => message.event.eventId)).toEqual([back!.event.eventId]);
    expect(rest).toHaveLength(1);
    expect(await db.selectFrom("slack_pending_replays").select("event_id").execute()).toHaveLength(2);
  });

  // Codex P1-11. Faults: two admins at the same channel revision both writing grants, or both binding a project.
  it("lets exactly one of two concurrent grant or binding writers win a revision", async () => {
    await bootstrapSlackDatabase(db as never);
    const slack = new SlackRepository(db as never);
    await slack.saveInstallation({ appId: "A1", teamId: "T1", organizationId: "org_1", installedBy: "user_admin", botUserId: "UBOT", encryptedBotToken: "sealed" });
    const generation = (await slack.getInstallation("A1", "T1"))!.generation;
    const repo = new SlackRouteSettingsRepository(db);
    const grants = await Promise.all(["hubspot", "linear", "notion", "jira"].map((grantId) =>
      repo.setGrant("A1", "T1", "C1", grantId, "read", "user_admin", { baseRevision: 0, generation })));
    expect(grants.map((result) => result.status).sort()).toEqual(["conflict", "conflict", "conflict", "ok"]);
    expect((await repo.channelRoutes("A1", "T1", ["C1"])).grants.get("C1")).toHaveLength(1);
    const mixed = await Promise.all([repo.removeGrant("A1", "T1", "C1", "hubspot", "user_admin", { baseRevision: 1, generation }),
      repo.setGrant("A1", "T1", "C1", "github", "write", "user_admin", { baseRevision: 1, generation }),
      repo.setChannelRoute("A1", "T1", "C1", { route: "org_agent", baseRevision: 1 }, "user_admin", generation)]);
    expect(mixed.map((result) => typeof result === "string" ? result : result.status).sort()).toEqual(["conflict", "conflict", "ok"]);
    expect((await repo.channelRoute("A1", "T1", "C1"))?.revision).toBe(2);

    const binding = { appId: "A1", teamId: "T1", channelId: "C2", organizationId: "org_1", approvedOutput: true, configuredBy: "user_admin" };
    const bound = await Promise.all([slack.saveChannelBinding({ ...binding, scopeId: "10000000-0000-4000-8000-000000000001" }, { baseRevision: 0 }),
      slack.saveChannelBinding({ ...binding, scopeId: "20000000-0000-4000-8000-000000000002" }, { baseRevision: 0 })]);
    expect(bound.map((result) => result.status).sort()).toEqual(["conflict", "ok"]);
    const rebound = await Promise.all([slack.saveChannelBinding({ ...binding, scopeId: "30000000-0000-4000-8000-000000000003" }, { baseRevision: 1 }),
      slack.saveChannelBinding({ ...binding, scopeId: "40000000-0000-4000-8000-000000000004" }, { baseRevision: 1 })]);
    expect(rebound.map((result) => result.status).sort()).toEqual(["conflict", "ok"]);
    expect((await repo.channelRoute("A1", "T1", "C2"))?.revision).toBe(2);
  });

  it("admits only one of two concurrent requests at $17 with a $2 ceiling and a $20 cap", async () => {
    const spend = new SlackSpendRepository(db as never);
    const base = { appId: "A1", teamId: "T1", orgId: "org_1", actorId: "user_theo" };
    await spend.reserve({ ...base, eventId: "EvSeed" });
    // spent + reserved + ceiling must fit the cap: $17 + $2 fits once, a second $2 would reach $21.
    await spend.settle({ appId: "A1", teamId: "T1", eventId: "EvSeed" }, 17_000_000);
    const outcomes = await Promise.all([spend.reserve({ ...base, eventId: "EvA" }), spend.reserve({ ...base, eventId: "EvB" })]);
    expect(outcomes.map((o) => o.status).sort()).toEqual(["at_cap", "reserved"]);
  });
});
