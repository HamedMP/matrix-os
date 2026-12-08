/**
 * Spec 2795 B3 (R-S10, Figma 42.3), through the real Slack app routes on Postgres with a fake Slack API.
 * Outcomes: the table lists only channels the bot is in (never Slack Connect) with their route, grants
 * and who can ask; admins change routes (revision-checked) and grants; members read only; a disabled
 * channel never runs even with a project binding; an old binding still routes as a project.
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
import { SlackChannelNameCache, CHANNEL_NAME_TTL_MS, CHANNEL_NAMES_PER_WORKSPACE } from "../../packages/platform/src/slack/channel-directory.js";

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
const api = { exchangeCode: vi.fn(), postMessage: vi.fn(), replies: vi.fn(), history: vi.fn(), addReaction: vi.fn(), conversationInfo: vi.fn(), listBotChannels: vi.fn() };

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
  api.listBotChannels.mockResolvedValue({ nextCursor: null, channels: [
    { id: "C100", name: "eng-help", isPrivate: false, isExtShared: false }, { id: "C200", name: "sales", isPrivate: false, isExtShared: false },
    { id: "C300", name: "general", isPrivate: false, isExtShared: false }, { id: "C400", name: "partner-acme", isPrivate: true, isExtShared: true }] });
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

const channels = () => app.request("/api/slack/workspaces/T123/channels");
const setRoute = (channel: string, route: string, baseRevision: number) => app.request(`/api/slack/workspaces/T123/channels/${channel}/route`,
  { method: "PUT", headers: { "content-type": "application/json", origin: config.publicBaseUrl }, body: JSON.stringify({ route, whoCanAsk: "members", baseRevision }) });
const grant = (channel: string, id: string, method = "PUT") => app.request(`/api/slack/workspaces/T123/channels/${channel}/grants/${id}`,
  { method, headers: { "content-type": "application/json", origin: config.publicBaseUrl }, body: method === "PUT" ? JSON.stringify({ access: "read" }) : undefined });
async function bindProject(channelId: string) {
  await repo.saveChannelBinding({ appId: "A123", teamId: "T123", channelId, organizationId: org, scopeId: "10000000-0000-4000-8000-000000000001", approvedOutput: true, configuredBy: "user_admin" });
}

describe("Slack channels, routes and grants (42.3)", () => {
  it("lists only channels the bot is in, without Slack Connect, with each route and its grants", async () => {
    await bindProject("C100");
    expect((await setRoute("C200", "org_agent", 0)).status).toBe(200);
    expect((await setRoute("C300", "disabled", 0)).status).toBe(200);
    expect((await grant("C200", "hubspot")).status).toBe(200);
    const page = await (await channels()).json();
    expect(page.canEdit).toBe(true);
    expect(page.channels.map((row: { channelId: string; route: string }) => [row.channelId, row.route])).toEqual([["C100", "project"], ["C200", "org_agent"], ["C300", "disabled"]]);
    expect(page.channels[1].grants).toEqual([{ grantId: "hubspot", access: "read" }]);
    expect(JSON.stringify(page)).not.toContain("partner-acme");
  });

  it("refuses a stale route write and lets the current revision through", async () => {
    expect((await setRoute("C200", "org_agent", 0)).status).toBe(200);
    expect((await setRoute("C200", "disabled", 0)).status).toBe(409);
    expect((await setRoute("C200", "disabled", 1)).status).toBe(200);
    expect((await setRoute("C200", "unbound", 2)).status).toBe(200);
    // Unbound keeps its revision history, so an admin holding revision 1 still gets a conflict.
    expect((await (await channels()).json()).channels[1]).toMatchObject({ route: "unbound", revision: 3 });
    expect((await setRoute("C200", "org_agent", 1)).status).toBe(409);
    expect((await setRoute("C200", "org_agent", 0)).status).toBe(409);
  });

  it("lets members read but not change anything", async () => {
    admin = false;
    expect((await (await channels()).json()).canEdit).toBe(false);
    expect((await setRoute("C200", "org_agent", 0)).status).toBe(403);
    expect((await grant("C200", "hubspot")).status).toBe(403);
  });

  it("removes a grant on the next read", async () => {
    await grant("C200", "hubspot");
    expect((await grant("C200", "hubspot", "DELETE")).status).toBe(204);
    expect((await (await channels()).json()).channels[1].grants).toEqual([]);
  });

  it("answers 503 when Slack's channel list is unavailable, never an empty success", async () => {
    api.listBotChannels.mockRejectedValueOnce(new Error("slack down"));
    const response = await channels();
    expect(response.status).toBe(503);
  });

  it("never runs a disabled channel even with a project binding; an old binding still routes as a project", async () => {
    await link();
    await routeSettings.update("A123", "T123", { ...routesOn(), baseRevision: 0 }, "user_admin");
    await bindProject("C100");
    await bindProject("C300");
    await setRoute("C300", "disabled", 0);
    await event(mention("C100", "130.000"), "Ev10");
    expect(dispatch).toHaveBeenCalledTimes(1);
    await event(mention("C300", "131.000"), "Ev11");
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(api.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ channelId: "C300", text: SLACK_ROUTE_DISABLED_NOTICE.unbound }));
  });
});

describe("Slack channel name cache", () => {
  it("expires names after 15 minutes and caps each workspace", () => {
    let now = 0;
    const cache = new SlackChannelNameCache(() => now);
    cache.remember("T1", "C1", "eng");
    expect(cache.name("T1", "C1")).toBe("eng");
    now = CHANNEL_NAME_TTL_MS;
    expect(cache.name("T1", "C1")).toBeNull();
    for (let i = 0; i <= CHANNEL_NAMES_PER_WORKSPACE; i++) cache.remember("T1", `C${i}`, `c${i}`);
    expect(cache.size).toBe(CHANNEL_NAMES_PER_WORKSPACE);
  });
});
