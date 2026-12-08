/**
 * Spec 2795 B1 (R-S1, R-S2, R-X2), through the real Slack app routes on Postgres.
 * Outcomes: admins switch routes; disabled routes answer once per channel per day and
 * dispatch nothing; unlinked people get one connect DM per day and their message runs
 * exactly once after linking; stale or non-admin writes are refused.
 */
import { createHmac } from "node:crypto";
import { Kysely, sql, type Transaction } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootstrapSlackDatabase, type SlackDatabase } from "../../packages/platform/src/slack/database.js";
import { SlackRepository } from "../../packages/platform/src/slack/repository.js";
import { createSlackAppRoutes } from "../../packages/platform/src/slack/routes.js";
import { encryptSlackToken } from "../../packages/platform/src/slack/security.js";
import { migrateMessagingV2 } from "../../packages/platform/src/database/migrations/messaging-v2.js";
import { SlackRouteSettingsRepository, type SlackMessagingV2Database } from "../../packages/platform/src/slack/route-settings.js";
import { loadMessagingPayloadKeys, SlackReplayStore } from "../../packages/platform/src/slack/replay.js";
import { createMessagingFeatureGate, type MessagingFeatureGate } from "../../packages/platform/src/messaging-rabbit/feature-gate.js";
import { SLACK_AT_CAP_NOTICE, SLACK_ROUTE_DISABLED_NOTICE } from "@matrix-os/contracts";
import { SlackSpendRepository } from "../../packages/platform/src/slack/spend.js";
import { createRealCollaborationTestDatabase } from "../gateway/collaboration-test-support.js";

let clock = new Date("2026-09-30T10:00:00Z");
const config = { appId: "A123", clientId: "123.456", clientSecret: "c".repeat(32), signingSecret: "s".repeat(32), tokenEncryptionKey: Buffer.alloc(32, 42).toString("base64"), publicBaseUrl: "https://app.matrix-os.com" };
const org = "org_company";
let db: Kysely<SlackDatabase>;
let destroy: () => Promise<void>;
let repo: SlackRepository;
let routeSettings: SlackRouteSettingsRepository;
let replay: SlackReplayStore;
let actor: string | null;
let admin: boolean;
let flags: string;
let app: ReturnType<typeof createSlackAppRoutes>;
const dispatch = vi.fn();
const api = { exchangeCode: vi.fn(), postMessage: vi.fn(), replies: vi.fn(), history: vi.fn(), addReaction: vi.fn(), conversationInfo: vi.fn() };

function signed(payload: unknown) {
  const body = JSON.stringify(payload), timestamp = String(clock.getTime() / 1000);
  return { method: "POST", body, headers: { "content-type": "application/json", "x-slack-request-timestamp": timestamp,
    "x-slack-signature": `v0=${createHmac("sha256", config.signingSecret).update(`v0:${timestamp}:${body}`).digest("hex")}` } };
}
const envelope = (event: object, eventId: string) => ({ type: "event_callback", api_app_id: config.appId, team_id: "T123", event_id: eventId, event });
const eventTs = (offsetMs = 456) => ((clock.getTime() + offsetMs) / 1000).toFixed(6);
const dm = (text: string, ts = eventTs()) => ({ type: "message", channel_type: "im", user: "U123", channel: "D123", text, ts });
const mention = (channel = "C123", ts = eventTs()) => ({ type: "app_mention", user: "U123", channel, text: "<@UBOT> summarize", ts });
const event = (payload: object, id: string) => app.request("/webhooks/slack/events", signed(envelope(payload, id)));
const put = (body: object) => app.request("/api/slack/workspaces/T123/routes", { method: "PUT", headers: { "content-type": "application/json", origin: config.publicBaseUrl }, body: JSON.stringify({ generation: 1, ...body }) });
const routesOn = (overrides: object = {}) => ({ routes: { dm: true, bound: true, unbound: false, rabbit: false, ...overrides }, connectDm: true });

function makeApp(spend?: SlackSpendRepository, gate: MessagingFeatureGate = createMessagingFeatureGate({ env: { MATRIX_FLAGS: flags } })) {
  return createSlackAppRoutes({ config, repository: repo, api, resolveActor: async () => actor,
    resolveDestination: async ({ event: inbound }) => ({ ownerId: inbound.kind === "direct_message" ? "user_employee" : "user_admin", runtimeId: "runtime_1" }),
    requireOrgAdmin: async () => admin, isCurrentMember: async () => true, authorizeChannelBinding: async () => true,
    authenticateRuntime: async () => ({ ownerId: actor! }), authorizeReply: async () => true, dispatch, now: () => clock,
    messaging: { gate, routeSettings, replay, spend } });
}

beforeEach(async () => {
  clock = new Date("2026-09-30T10:00:00Z");
  if (process.env.MATRIX_TEST_POSTGRES_URL) {
    const fixture = await createRealCollaborationTestDatabase();
    db = fixture.db as unknown as Kysely<SlackDatabase>; destroy = fixture.destroy;
  } else {
    const instance = await KyselyPGlite.create();
    db = new Kysely<SlackDatabase>({ dialect: instance.dialect }); destroy = () => db.destroy();
  }
  // Migration first, then the Slack ensure: the fresh-database order the platform uses.
  await migrateMessagingV2(db as never);
  await bootstrapSlackDatabase(db);
  repo = new SlackRepository(db, { now: () => clock });
  const v2db = db as unknown as Kysely<SlackMessagingV2Database>;
  routeSettings = new SlackRouteSettingsRepository(v2db, { now: () => clock });
  replay = new SlackReplayStore(v2db, loadMessagingPayloadKeys({}, config.tokenEncryptionKey), { now: () => clock });
  actor = "user_admin"; admin = true; flags = "all";
  vi.resetAllMocks();
  api.postMessage.mockResolvedValue({ ts: "123.999" });
  api.conversationInfo.mockResolvedValue({ isExternalShared: false, canAccess: true });
  dispatch.mockImplementation(async (input) => ({ ownerId: input.event.kind === "direct_message" ? "user_employee" : "user_admin" }));
  await repo.saveInstallation({ appId: "A123", teamId: "T123", organizationId: org, installedBy: "user_admin", botUserId: "UBOT",
    encryptedBotToken: encryptSlackToken("xoxb-secret", config.tokenEncryptionKey, "A123:T123") });
  app = makeApp();
});
afterEach(async () => { await app.shutdownSlack(); await destroy(); });

async function link() {
  await repo.createChallenge({ hash: "f".repeat(64), appId: "A123", teamId: "T123", slackUserId: "U123" });
  await repo.completeLink({ hash: "f".repeat(64), actorId: "user_employee", organizationId: org });
}

async function reinstallWorkspace() {
  await repo.revokeInstallation("A123", "T123", {
    inTransaction: (trx) => routeSettings.purgeWorkspace("A123", "T123", trx as unknown as Transaction<SlackMessagingV2Database>),
  });
  await repo.saveInstallation({ appId: "A123", teamId: "T123", organizationId: org, installedBy: "user_admin", botUserId: "UBOT",
    encryptedBotToken: encryptSlackToken("xoxb-fresh", config.tokenEncryptionKey, "A123:T123") });
}

describe("Slack route switches (R-S1, R-X2)", () => {
  it("refuses a stale Settings snapshot after reinstall even when the revision matches", async () => {
    const snapshot = await (await app.request("/api/slack/workspaces/T123/routes")).json();
    await reinstallWorkspace();

    const response = await put({ ...routesOn(), baseRevision: snapshot.revision, generation: snapshot.generation });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "conflict", current: { generation: 3, revision: 0 } });
    expect(await routeSettings.get("A123", "T123")).toMatchObject({ revision: 0, routes: { dm: false, bound: false } });
  });

  it("keeps an old replay worker from borrowing a replacement installation's queue or settling its receipt", async () => {
    const key = { appId: "A123", teamId: "T123", eventId: "EvR1" };
    const old = await repo.claimEvent(key, "digest", { replayGeneration: 1 });
    expect(old.outcome).toBe("claimed");
    if (old.outcome !== "claimed") throw new Error("Missing replay lease");
    await reinstallWorkspace();
    expect(await replay.hold({ ...key, userId: "U123", channelId: "D123", kind: "direct_message", text: "question", ts: eventTs() }, 3)).toBe("held");

    expect(await replay.claim("A123", "T123", "U123", 1)).toEqual([]);
    expect(await repo.settleEvent(key, old.leaseToken, true, 1)).toBe(false);
    expect(await db.selectFrom("slack_event_receipts").select("state").where("event_id", "=", key.eventId).executeTakeFirst()).toEqual({ state: "pending" });
    expect(await repo.claimEvent({ ...key, eventId: "EvR2" }, "digest", { replayGeneration: 1 })).toEqual({ outcome: "conflict" });
    expect(await replay.claim("A123", "T123", "U123", 3)).toHaveLength(1);
  });

  it("starts with every route off, lets an admin switch them, and refuses a stale write with the current state", async () => {
    const initial = await (await app.request("/api/slack/workspaces/T123/routes")).json();
    expect(initial).toMatchObject({ routes: { dm: false, bound: false, unbound: false, rabbit: false }, connectDm: true, revision: 0, guests: "denied", canEdit: true });
    const saved = await put({ ...routesOn(), baseRevision: 0 });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ routes: { dm: true, bound: true }, revision: 1 });
    const stale = await put({ ...routesOn({ dm: false }), baseRevision: 0 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: "conflict", current: { revision: 1, routes: { dm: true } } });
  });

  it("refuses non-admin writes but lets members read with canEdit false", async () => {
    admin = false;
    expect((await put({ ...routesOn(), baseRevision: 0 })).status).toBe(403);
    expect(await (await app.request("/api/slack/workspaces/T123/routes")).json()).toMatchObject({ canEdit: false });
    expect((await routeSettings.get("A123", "T123")).revision).toBe(0);
  });

  it("keeps the first settings save from crossing an uninstall and reinstall", async () => {
    const update = routeSettings.update.bind(routeSettings);
    vi.spyOn(routeSettings, "update").mockImplementationOnce(async (...args) => {
      await reinstallWorkspace();
      return update(...args);
    });

    expect((await put({ ...routesOn(), baseRevision: 0 })).status).toBe(403);
    expect(await routeSettings.get("A123", "T123")).toMatchObject({ revision: 0, routes: { dm: false, bound: false } });
  });

  it("answers 503 unavailable, not 404, while studio_v2_messaging is off", async () => {
    flags = "studio_v2"; app = makeApp();
    const response = await app.request("/api/slack/workspaces/T123/routes");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
  });

  it("answers a disabled route once per channel per day and dispatches nothing", async () => {
    await link();
    expect((await event(mention(), "Ev1")).status).toBe(200);
    expect((await event(mention("C123", eventTs(789)), "Ev2")).status).toBe(200);
    expect(dispatch).not.toHaveBeenCalled();
    expect(api.postMessage).toHaveBeenCalledTimes(1);
    expect(api.postMessage.mock.calls[0][0]).toMatchObject({ channelId: "C123", threadTs: eventTs(), text: SLACK_ROUTE_DISABLED_NOTICE.unbound });
    clock = new Date(clock.getTime() + 24 * 3_600_000 + 1_000);
    expect((await event(mention(), "Ev3")).status).toBe(200);
    expect(api.postMessage).toHaveBeenCalledTimes(2);
  });

  it("dispatches an enabled DM route", async () => {
    await link();
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin", 1);
    expect((await event(dm("hello"), "Ev1")).status).toBe(200);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("keeps the legacy behavior while the flag is off", async () => {
    flags = "-all"; app = makeApp();
    await link();
    await event(dm("hello"), "Ev1");
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(api.postMessage).not.toHaveBeenCalled();
  });

  it("enforces saved workspace switches and requester caps when the Slack child flag is off", async () => {
    await link();
    await routeSettings.update("A123", "T123", { ...routesOn({ dm: false }), baseRevision: 0 }, "user_admin", 1);
    await repo.saveChannelBinding({ appId: "A123", teamId: "T123", organizationId: org, channelId: "C123",
      scopeId: "11111111-1111-4111-8111-111111111111", approvedOutput: true, configuredBy: "user_admin" }, { baseRevision: 0 });
    const spend = new SlackSpendRepository(db as never, { now: () => clock });
    await spend.setCap(org, "user_employee", { capMicrousd: 0, baseRevision: 0 }, "user_admin");
    flags = "all,-messaging_slack_routes";
    app = makeApp(spend);
    expect((await event(dm("disabled route"), "EvDm")).status).toBe(200);
    expect((await event(mention(), "EvCap")).status).toBe(200);
    expect(dispatch).not.toHaveBeenCalled();
    expect(api.postMessage).toHaveBeenCalledWith(expect.objectContaining({ text: SLACK_ROUTE_DISABLED_NOTICE.dm }));
    expect(api.postMessage).toHaveBeenCalledWith(expect.objectContaining({ text: SLACK_AT_CAP_NOTICE }));
  });

  // codex P1-3: the Slack routes kill switch alone turns v2 off, exactly like studio_v2_messaging off.
  it("falls back to legacy dispatch, 503 settings and no replay when only messaging_slack_routes is off", async () => {
    flags = "all,-messaging_slack_routes"; app = makeApp();
    for (const path of ["/api/slack/workspaces", "/api/slack/workspaces/T123/routes", "/api/slack/workspaces/T123/summary"]) {
      const response = await app.request(path);
      expect([path, response.status, await response.json()]).toEqual([path, 503, { error: "unavailable" }]);
    }
    expect((await put({ ...routesOn(), baseRevision: 0 })).status).toBe(503);
    expect((await routeSettings.get("A123", "T123")).revision).toBe(0);
    await link();
    // Every v2 route is off for this workspace: v2 would answer with a notice and dispatch nothing.
    expect((await event(dm("hello"), "Ev1")).status).toBe(200);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(api.postMessage).not.toHaveBeenCalled();
    // Held messages wait (until their 24 h expiry) while the switch is off.
    await replay.hold({ appId: "A123", teamId: "T123", userId: "U123", channelId: "D123", kind: "direct_message", text: "held", eventId: "EvH", ts: "1.0" }, 1);
    await app.replayPending();
    await app.shutdownSlack();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(await (db as unknown as Kysely<SlackMessagingV2Database>).selectFrom("slack_pending_replays").select("event_id").execute()).toEqual([{ event_id: "EvH" }]);
  });
});

describe("Connect DM and replay for unlinked people (R-S2)", () => {
  it("sends one connect DM per day, holds up to three messages, and replays them exactly once after linking", async () => {
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin", 1);
    for (const [index, id] of ["Ev1", "Ev2", "Ev3", "Ev4"].entries()) expect((await event(dm(`question ${index}`, eventTs(-10_000 + index)), id)).status).toBe(200);
    expect(api.postMessage).toHaveBeenCalledTimes(1);
    expect(api.postMessage.mock.calls[0][0].text).toContain("https://app.matrix-os.com/slack/link?token=");
    expect(dispatch).not.toHaveBeenCalled();
    const held = await (db as unknown as Kysely<SlackMessagingV2Database>).selectFrom("slack_pending_replays").selectAll().execute();
    expect(held).toHaveLength(3);
    expect(JSON.stringify(held)).not.toContain("question");
    // Linking completes through the real route; the replay runs once per held message.
    const token = new URL(api.postMessage.mock.calls[0][0].text.split(" ").pop()).searchParams.get("token")!;
    actor = "user_employee";
    const linked = await app.request("/api/slack/link/complete", { method: "POST", headers: { "content-type": "application/json", origin: config.publicBaseUrl }, body: JSON.stringify({ token }) });
    expect(linked.status).toBe(200);
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(3), { timeout: 5_000 });
    expect(dispatch.mock.calls.map((call) => call[0].event.text)).toEqual(["question 0", "question 1", "question 2"]);
    // Replies and context reads use the replay's own receipt (Greptile #4144).
    expect(dispatch.mock.calls.every((call) => /^EvR/.test(call[0].event.eventId) && call[0].destination.eventId === call[0].event.eventId)).toBe(true);
    expect(await (db as unknown as Kysely<SlackMessagingV2Database>).selectFrom("slack_pending_replays").selectAll().execute()).toEqual([]);
    // A second link completion finds nothing to replay.
    expect(await replay.claim("A123", "T123", "U123", 1)).toEqual([]);
  });

  it("lists a workspace that sorts after the first 200 installations (Greptile #4144)", async () => {
    for (let i = 0; i < 205; i++) {
      const teamId = `T0${String(i).padStart(4, "0")}`;
      await repo.saveInstallation({ appId: "A123", teamId, organizationId: `org_other_${i % 3}`, installedBy: "user_x", botUserId: "UBOT",
        encryptedBotToken: encryptSlackToken("xoxb-secret", config.tokenEncryptionKey, `A123:${teamId}`) });
    }
    const member = vi.fn(async ({ organizationId }: { organizationId: string }) => organizationId === org);
    const scoped = createSlackAppRoutes({ config, repository: repo, api, resolveActor: async () => actor,
      resolveDestination: async () => ({ ownerId: "user_admin", runtimeId: "runtime_1" }), requireOrgAdmin: async () => admin, isCurrentMember: member,
      authorizeChannelBinding: async () => true, authenticateRuntime: async () => ({ ownerId: actor! }), authorizeReply: async () => true, dispatch, now: () => clock,
      messaging: { gate: createMessagingFeatureGate({ env: { MATRIX_FLAGS: flags } }), routeSettings, replay } });
    const listed = await (await scoped.request("/api/slack/workspaces")).json();
    expect(listed.workspaces.map((row: { teamId: string }) => row.teamId)).toEqual(["T123"]);
    // Membership is checked once per organization, not once per workspace.
    expect(member.mock.calls.length).toBeLessThanOrEqual(4);
    await scoped.shutdownSlack();
  });

  it("retries the connect DM when Slack refused the first send, instead of going silent for a day (Greptile #4144)", async () => {
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin", 1);
    api.postMessage.mockRejectedValueOnce(new Error("rate limited"));
    await event(dm("first"), "Ev1");
    await event(dm("second"), "Ev2");
    const connects = api.postMessage.mock.calls.filter((call) => String(call[0].text).includes("/slack/link"));
    expect(connects).toHaveLength(2);
  });

  it("keeps a put-back message's original expiry and drops it after 24 hours (Greptile #4144)", async () => {
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin", 1);
    await event(dm("question"), "Ev1");
    await link();
    dispatch.mockRejectedValue(new Error("owner offline"));
    await app.replayPending();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
    const rows = () => (db as unknown as Kysely<SlackMessagingV2Database>).selectFrom("slack_pending_replays").select("expires_at").execute();
    await vi.waitFor(async () => expect(await rows()).toHaveLength(1));
    expect(new Date((await rows())[0]!.expires_at).getTime()).toBe(clock.getTime() + 24 * 3_600_000);
    clock = new Date(clock.getTime() + 23 * 3_600_000);
    await app.replayPending();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
    await vi.waitFor(async () => expect(new Date((await rows())[0]!.expires_at).getTime()).toBe(clock.getTime() + 3_600_000));
  });

  it("puts a message back when its replay fails, and the periodic pass replays it", async () => {
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin", 1);
    await event(dm("question"), "Ev1");
    await link();
    dispatch.mockRejectedValueOnce(new Error("owner offline"));
    await app.replayPending();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () => expect(await (db as unknown as Kysely<SlackMessagingV2Database>).selectFrom("slack_pending_replays").selectAll().execute()).toHaveLength(1));
    clock = new Date(clock.getTime() + 60_000);
    await app.replayPending();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
  });

  it("replays nothing after 24 hours", async () => {
    await replay.hold({ appId: "A123", teamId: "T123", userId: "U123", channelId: "D123", kind: "direct_message", text: "late", eventId: "EvL", ts: "1.0" }, 1);
    clock = new Date(clock.getTime() + 24 * 3_600_000);
    expect(await replay.claim("A123", "T123", "U123", 1)).toEqual([]);
    expect(await replay.sweep()).toBe(1);
  });

  // codex P0-3: held messages are leased in place; nothing is deleted before its receipt completes.
  const heldIds = async () => (await (db as unknown as Kysely<SlackMessagingV2Database>).selectFrom("slack_pending_replays").select("event_id").orderBy("event_id").execute()).map((row) => row.event_id);
  const held = (eventId: string, ts: string, text = "question") => ({ appId: "A123", teamId: "T123", userId: "U123", channelId: "D123", kind: "direct_message" as const, text, eventId, ts });

  it("does not hold a message after the installation it arrived under is removed and replaced", async () => {
    const hold = replay.hold.bind(replay);
    vi.spyOn(replay, "hold").mockImplementationOnce(async (...args) => {
      await reinstallWorkspace();
      return hold(...args);
    });

    expect((await event(dm("hello from before reinstall"), "EvOld")).status).toBe(200);
    expect(await heldIds()).toEqual([]);
    expect(api.postMessage).not.toHaveBeenCalled();
  });

  it("reaches a healthy workspace behind a full page of paused linked users", async () => {
    const healthy = { teamId: "T456", organizationId: "org_healthy" };
    await repo.saveInstallation({ appId: "A123", ...healthy, installedBy: "user_admin", botUserId: "UBOT",
      encryptedBotToken: encryptSlackToken("xoxb-healthy", config.tokenEncryptionKey, "A123:T456") });
    await routeSettings.update("A123", healthy.teamId, { ...routesOn(), baseRevision: 0 }, "user_admin", 1);
    await sql`INSERT INTO slack_employee_links (app_id, team_id, slack_user_id, actor_id, organization_id, created_at)
      SELECT 'A123', 'T123', 'U' || n, 'user_' || n, ${org}, ${clock}::timestamptz FROM generate_series(100, 119) AS n
      UNION ALL SELECT 'A123', 'T456', 'U123', 'user_employee', ${healthy.organizationId}, ${clock}::timestamptz`.execute(db);
    for (let user = 100; user < 120; user++) {
      expect(await replay.hold({ ...held(`Ev${user}`, "1.0"), userId: `U${user}` }, 1)).toBe("held");
    }
    expect(await replay.hold({ ...held("EvHealthy", "2.0"), teamId: healthy.teamId }, 1)).toBe("held");
    await app.shutdownSlack();
    app = makeApp(undefined, {
      ...createMessagingFeatureGate({ env: { MATRIX_FLAGS: "all" } }),
      isEnabled: async (_flag, subject) => subject === healthy.organizationId,
    });

    await app.replayPending();
    expect(dispatch).not.toHaveBeenCalled();
    await app.replayPending();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
    expect(dispatch.mock.calls[0]?.[0].event.teamId).toBe(healthy.teamId);
    await vi.waitFor(async () => expect(await heldIds()).toHaveLength(20));
  });

  it("keeps a held message when the replay dies between the claim and admission, and replays it on a later pass (codex P0-3)", async () => {
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin", 1);
    await replay.hold(held("Ev1", "1.0"), 1);
    await link();
    // The platform dies right after claiming the held message: the receipt is never acquired and nothing is admitted.
    const claimEvent = repo.claimEvent.bind(repo);
    const crash = vi.spyOn(repo, "claimEvent").mockImplementationOnce(async () => { throw new Error("platform restarted"); });
    await app.replayPending();
    await vi.waitFor(() => expect(crash).toHaveBeenCalledTimes(1));
    await app.shutdownSlack();
    expect(dispatch).not.toHaveBeenCalled();
    expect(await heldIds()).toEqual(["Ev1"]);
    crash.mockImplementation(claimEvent);
    // A new worker after the restart finds the message and delivers it exactly once.
    clock = new Date(clock.getTime() + 5 * 60_000);
    app = makeApp();
    await app.replayPending();
    await vi.waitFor(async () => expect(await heldIds()).toEqual([]));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0].event.text).toBe("question");
  });

  it("does not hand a claimed message to a second worker until the lease lapses, and keeps its expiry (codex P0-3)", async () => {
    await replay.hold(held("Ev1", "1.0"), 1);
    const expiry = clock.getTime() + 24 * 3_600_000;
    // pendingUsers lists only linked people: unlinked holders (the usual case) never crowd them out.
    expect(await replay.pendingUsers()).toEqual([]);
    await sql`INSERT INTO slack_employee_links (app_id, team_id, slack_user_id, actor_id, organization_id, created_at)
      VALUES ('A123', 'T123', 'U123', 'user_employee', ${org}, ${clock})`.execute(db);
    const first = await replay.claim("A123", "T123", "U123", 1);
    expect(first.map((message) => message.event.text)).toEqual(["question"]);
    // The first worker crashed without releasing: the row is still there, leased.
    expect(await replay.claim("A123", "T123", "U123", 1)).toEqual([]);
    expect(await replay.pendingUsers()).toEqual([]);
    clock = new Date(clock.getTime() + 5 * 60_000);
    expect(await replay.pendingUsers()).toEqual([{ appId: "A123", teamId: "T123", slackUserId: "U123" }]);
    const second = await replay.claim("A123", "T123", "U123", 1);
    expect(second).toHaveLength(1);
    // The lapsed lease cannot delete or release the row the new worker holds.
    expect(await replay.complete(first[0]!)).toBe(false);
    await replay.release(first[0]!);
    expect(await replay.claim("A123", "T123", "U123", 1)).toEqual([]);
    const rows = await (db as unknown as Kysely<SlackMessagingV2Database>).selectFrom("slack_pending_replays").select("expires_at").execute();
    expect(rows.map((row) => new Date(row.expires_at).getTime())).toEqual([expiry]);
    expect(await replay.complete(second[0]!)).toBe(true);
    expect(await heldIds()).toEqual([]);
  });

  it("keeps a held message whose decryption key is missing instead of deleting it (codex P0-3)", async () => {
    await replay.hold(held("Ev1", "1.0"), 1);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const rotated = new SlackReplayStore(db as unknown as Kysely<SlackMessagingV2Database>, [{ id: "p2", key: Buffer.alloc(32, 9) }], { now: () => clock });
    expect(await rotated.claim("A123", "T123", "U123", 1)).toEqual([]);
    expect(warn).toHaveBeenCalledWith("[slack] held message key unavailable");
    warn.mockRestore();
    expect(await heldIds()).toEqual(["Ev1"]);
    // Once the key is back the message is still replayable, after the unreadable backoff.
    clock = new Date(clock.getTime() + 61 * 60_000);
    expect((await replay.claim("A123", "T123", "U123", 1)).map((message) => message.event.text)).toEqual(["question"]);
    // Past its 24 h expiry the sweep removes it like any other.
    clock = new Date(clock.getTime() + 24 * 3_600_000);
    expect(await replay.sweep()).toBe(1);
  });

  it("deletes exactly the replayed message and keeps the one whose replay failed (codex P0-3)", async () => {
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin", 1);
    await replay.hold(held("Ev1", "1.0", "first"), 1);
    await replay.hold(held("Ev2", "2.0", "second"), 1);
    await link();
    dispatch.mockImplementation(async (input) => {
      if (input.event.text === "second") throw new Error("owner offline");
      return { ownerId: "user_employee" };
    });
    await app.replayPending();
    await vi.waitFor(() => expect(dispatch.mock.calls.map((call) => call[0].event.text)).toEqual(["first", "second"]));
    await app.shutdownSlack();
    expect(await heldIds()).toEqual(["Ev2"]);
  });

  it("dispatches a held message once when two replay passes race (codex P0-3)", async () => {
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin", 1);
    await replay.hold(held("Ev1", "1.0"), 1);
    await link();
    const other = makeApp();
    await Promise.all([app.replayPending(), other.replayPending()]);
    await vi.waitFor(async () => expect(await heldIds()).toEqual([]));
    await Promise.all([app.shutdownSlack(), other.shutdownSlack()]);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("does not retarget a held message after its replay pins the link and the requester relinks", async () => {
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin", 1);
    await replay.hold(held("EvRace", "1.0"), 1);
    await link();
    const record = repo.recordDestination.bind(repo);
    const pin = vi.spyOn(repo, "recordDestination").mockImplementationOnce(async (...args) => {
      await record(...args);
      await repo.removeLink("A123", "T123", "user_employee");
    });
    await app.replayPending();
    await vi.waitFor(() => expect(pin).toHaveBeenCalledOnce());
    await app.shutdownSlack();
    expect(dispatch).not.toHaveBeenCalled();
    expect(await heldIds()).toEqual(["EvRace"]);
    pin.mockRestore();
    await repo.createChallenge({ hash: "a".repeat(64), appId: "A123", teamId: "T123", slackUserId: "U123" });
    await repo.completeLink({ hash: "a".repeat(64), actorId: "user_employee", organizationId: org });
    app = makeApp();
    await app.replayPending();
    await app.shutdownSlack();
    expect(await heldIds()).toEqual(["EvRace"]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("keeps a held message when the person is no longer linked at replay time (codex P0-3)", async () => {
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin", 1);
    await replay.hold(held("Ev1", "1.0"), 1);
    await link();
    const strict = createSlackAppRoutes({ config, repository: repo, api, resolveActor: async () => actor,
      resolveDestination: async () => ({ ownerId: "user_employee", runtimeId: "runtime_1" }), requireOrgAdmin: async () => admin, isCurrentMember: async () => false,
      authorizeChannelBinding: async () => true, authenticateRuntime: async () => ({ ownerId: actor! }), authorizeReply: async () => true, dispatch, now: () => clock,
      messaging: { gate: createMessagingFeatureGate({ env: { MATRIX_FLAGS: flags } }), routeSettings, replay } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await strict.replayPending();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith("[slack] held message replay failed", "Error"));
    await strict.shutdownSlack();
    warn.mockRestore();
    expect(dispatch).not.toHaveBeenCalled();
    // The original row stays under its own id and expiry; no second copy is held under the replay id.
    expect(await heldIds()).toEqual(["Ev1"]);
  });

  it("sends nothing and holds nothing when the admin turned the connect DM off", async () => {
    await routeSettings.update("A123", "T123", { routes: { dm: true, bound: true, unbound: false, rabbit: false }, connectDm: false, baseRevision: 0 }, "user_admin", 1);
    await event(dm("hello"), "Ev1");
    expect(api.postMessage).not.toHaveBeenCalled();
    expect(await replay.claim("A123", "T123", "U123", 1)).toEqual([]);
  });

  it("purges held messages and settings on uninstall", async () => {
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin", 1);
    await event(dm("hello"), "Ev1");
    const removed = await app.request("/api/slack/workspaces/T123", { method: "DELETE", headers: { origin: config.publicBaseUrl } });
    expect(removed.status).toBe(204);
    const v2 = db as unknown as Kysely<SlackMessagingV2Database>;
    expect(await v2.selectFrom("slack_pending_replays").selectAll().execute()).toEqual([]);
    expect(await v2.selectFrom("slack_route_settings").selectAll().execute()).toEqual([]);
  });
});
