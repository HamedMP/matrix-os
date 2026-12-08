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
    const taken = await Promise.all([store.take("A1", "T1", "U1"), store.take("A1", "T1", "U1")]);
    // Each held message goes to exactly one taker.
    expect(taken.flat()).toHaveLength(3);
  });

  it("admits only one of two concurrent requests at $19.50 with a $2 ceiling", async () => {
    const spend = new SlackSpendRepository(db as never);
    const base = { appId: "A1", teamId: "T1", orgId: "org_1", actorId: "user_theo" };
    await spend.reserve({ ...base, eventId: "EvSeed" });
    await spend.settle({ appId: "A1", teamId: "T1", eventId: "EvSeed" }, 19_500_000);
    const outcomes = await Promise.all([spend.reserve({ ...base, eventId: "EvA" }), spend.reserve({ ...base, eventId: "EvB" })]);
    expect(outcomes.map((o) => o.status).sort()).toEqual(["at_cap", "reserved"]);
  });
});
