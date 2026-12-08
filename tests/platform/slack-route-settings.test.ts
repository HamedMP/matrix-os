/**
 * Spec 2795 B1 (R-S1, R-S2, R-X2), through the real Slack app routes on Postgres.
 * Outcomes: admins switch routes; disabled routes answer once per channel per day and
 * dispatch nothing; unlinked people get one connect DM per day and their message runs
 * exactly once after linking; stale or non-admin writes are refused.
 */
import { createHmac } from "node:crypto";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootstrapSlackDatabase, type SlackDatabase } from "../../packages/platform/src/slack/database.js";
import { SlackRepository } from "../../packages/platform/src/slack/repository.js";
import { createSlackAppRoutes } from "../../packages/platform/src/slack/routes.js";
import { encryptSlackToken } from "../../packages/platform/src/slack/security.js";
import { migrateMessagingV2 } from "../../packages/platform/src/database/migrations/messaging-v2.js";
import { SlackRouteSettingsRepository, type SlackMessagingV2Database } from "../../packages/platform/src/slack/route-settings.js";
import { loadMessagingPayloadKeys, SlackReplayStore } from "../../packages/platform/src/slack/replay.js";
import { createMessagingFeatureGate } from "../../packages/platform/src/messaging-rabbit/feature-gate.js";
import { SLACK_ROUTE_DISABLED_NOTICE } from "@matrix-os/contracts";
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
const dm = (text: string, ts = "123.456") => ({ type: "message", channel_type: "im", user: "U123", channel: "D123", text, ts });
const mention = (channel = "C123", ts = "123.456") => ({ type: "app_mention", user: "U123", channel, text: "<@UBOT> summarize", ts });
const event = (payload: object, id: string) => app.request("/webhooks/slack/events", signed(envelope(payload, id)));
const put = (body: unknown) => app.request("/api/slack/workspaces/T123/routes", { method: "PUT", headers: { "content-type": "application/json", origin: config.publicBaseUrl }, body: JSON.stringify(body) });
const routesOn = (overrides: object = {}) => ({ routes: { dm: true, bound: true, unbound: false, rabbit: false, ...overrides }, connectDm: true });

function makeApp() {
  return createSlackAppRoutes({ config, repository: repo, api, resolveActor: async () => actor,
    resolveDestination: async ({ event: inbound }) => ({ ownerId: inbound.kind === "direct_message" ? "user_employee" : "user_admin", runtimeId: "runtime_1" }),
    requireOrgAdmin: async () => admin, isCurrentMember: async () => true, authorizeChannelBinding: async () => true,
    authenticateRuntime: async () => ({ ownerId: actor! }), authorizeReply: async () => true, dispatch, now: () => clock,
    messaging: { gate: createMessagingFeatureGate({ env: { MATRIX_FLAGS: flags } }), routeSettings, replay } });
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

describe("Slack route switches (R-S1, R-X2)", () => {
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

  it("answers 503 unavailable, not 404, while studio_v2_messaging is off", async () => {
    flags = "studio_v2"; app = makeApp();
    const response = await app.request("/api/slack/workspaces/T123/routes");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
  });

  it("answers a disabled route once per channel per day and dispatches nothing", async () => {
    await link();
    expect((await event(mention(), "Ev1")).status).toBe(200);
    expect((await event(mention("C123", "124.000"), "Ev2")).status).toBe(200);
    expect(dispatch).not.toHaveBeenCalled();
    expect(api.postMessage).toHaveBeenCalledTimes(1);
    expect(api.postMessage.mock.calls[0][0]).toMatchObject({ channelId: "C123", threadTs: "123.456", text: SLACK_ROUTE_DISABLED_NOTICE.unbound });
    clock = new Date(clock.getTime() + 24 * 3_600_000 + 1_000);
    expect((await event(mention("C123", "125.000"), "Ev3")).status).toBe(200);
    expect(api.postMessage).toHaveBeenCalledTimes(2);
  });

  it("dispatches an enabled DM route", async () => {
    await link();
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin");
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
});

describe("Connect DM and replay for unlinked people (R-S2)", () => {
  it("sends one connect DM per day, holds up to three messages, and replays them exactly once after linking", async () => {
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin");
    for (const [index, id] of ["Ev1", "Ev2", "Ev3", "Ev4"].entries()) expect((await event(dm(`question ${index}`, `12${index}.000`), id)).status).toBe(200);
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
    expect(await replay.take("A123", "T123", "U123")).toEqual([]);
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
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin");
    api.postMessage.mockRejectedValueOnce(new Error("rate limited"));
    await event(dm("first"), "Ev1");
    await event(dm("second"), "Ev2");
    const connects = api.postMessage.mock.calls.filter((call) => String(call[0].text).includes("/slack/link"));
    expect(connects).toHaveLength(2);
  });

  it("keeps a put-back message's original expiry and drops it after 24 hours (Greptile #4144)", async () => {
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin");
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
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin");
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
    await replay.hold({ appId: "A123", teamId: "T123", userId: "U123", channelId: "D123", kind: "direct_message", text: "late", eventId: "EvL", ts: "1.0" });
    clock = new Date(clock.getTime() + 24 * 3_600_000);
    expect(await replay.take("A123", "T123", "U123")).toEqual([]);
    expect(await replay.sweep()).toBe(1);
  });

  it("sends nothing and holds nothing when the admin turned the connect DM off", async () => {
    await routeSettings.update("A123", "T123", { routes: { dm: true, bound: true, unbound: false, rabbit: false }, connectDm: false, baseRevision: 0 }, "user_admin");
    await event(dm("hello"), "Ev1");
    expect(api.postMessage).not.toHaveBeenCalled();
    expect(await replay.take("A123", "T123", "U123")).toEqual([]);
  });

  it("purges held messages and settings on uninstall", async () => {
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin");
    await event(dm("hello"), "Ev1");
    const removed = await app.request("/api/slack/workspaces/T123", { method: "DELETE", headers: { origin: config.publicBaseUrl } });
    expect(removed.status).toBe(204);
    const v2 = db as unknown as Kysely<SlackMessagingV2Database>;
    expect(await v2.selectFrom("slack_pending_replays").selectAll().execute()).toEqual([]);
    expect(await v2.selectFrom("slack_route_settings").selectAll().execute()).toEqual([]);
  });
});
