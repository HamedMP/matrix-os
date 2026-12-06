import { createHmac } from "node:crypto";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSlackApi } from "../../packages/platform/src/slack/api.js";
import { bootstrapSlackDatabase, type SlackDatabase } from "../../packages/platform/src/slack/database.js";
import { SlackRepository } from "../../packages/platform/src/slack/repository.js";
import { createSlackAppRoutes, type SlackAppRouteOptions } from "../../packages/platform/src/slack/routes.js";
import { encryptSlackToken } from "../../packages/platform/src/slack/security.js";

const clock = new Date("2026-11-30T09:30:00.000Z");
const ownerId = "user_owner";
const organizationId = "org_workspace";
const runtime = { ownerId, runtimeId: "runtime_owner" };
const config = {
  appId: "A123", clientId: "123.456", clientSecret: "c".repeat(32), signingSecret: "s".repeat(32),
  tokenEncryptionKey: Buffer.alloc(32, 42).toString("base64"), publicBaseUrl: "https://app.matrix-os.test",
};
const channel = (id: string, name: string, changes: Record<string, unknown> = {}) => ({
  id, name, is_channel: true, is_group: false, is_im: false, is_mpim: false, is_archived: false, is_member: true,
  is_ext_shared: false, is_pending_ext_shared: false, ...changes,
});
let db: Kysely<SlackDatabase>;
let repo: SlackRepository;
let app: ReturnType<typeof createSlackAppRoutes>;
const fetchImpl = vi.fn<typeof fetch>();
const authenticateRuntime = vi.fn<NonNullable<SlackAppRouteOptions["authenticateRuntime"]>>();
const isCurrentMember = vi.fn<SlackAppRouteOptions["isCurrentMember"]>();

function makeApp(overrides: Partial<SlackAppRouteOptions> = {}) {
  return createSlackAppRoutes({
    config, repository: repo, api: createSlackApi({ ...config, fetchImpl }),
    authenticateRuntime, isCurrentMember,
    resolveActor: async () => ownerId, requireOrgAdmin: async () => false, authorizeChannelBinding: async () => false,
    resolveDestination: async () => { throw new Error("Discovery cannot resolve an event destination"); },
    dispatch: async () => { throw new Error("Discovery cannot dispatch an event"); },
    ...overrides,
  });
}

const request = (input: unknown, operation = "workspace-source") => app.request(`/internal/slack/${operation}`, {
  method: "POST", body: JSON.stringify(input), headers: { "content-type": "application/json" },
});
const read = async (input: unknown) => {
  const response = await request(input);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return response.json();
};
async function install(teamId: string) {
  await repo.saveInstallation({
    appId: config.appId, teamId, organizationId, installedBy: "user_admin", botUserId: "UBOT",
    encryptedBotToken: encryptSlackToken("xoxb-fixture", config.tokenEncryptionKey, config.appId + ":" + teamId),
  });
}
async function link(teamId: string, hashByte: string) {
  const hash = hashByte.repeat(64);
  await repo.createChallenge({ hash, appId: config.appId, teamId, slackUserId: "U123" });
  await repo.completeLink({ hash, actorId: ownerId, organizationId });
}
const page = (channels: readonly unknown[], cursor = "") =>
  Response.json({ ok: true, channels, response_metadata: { next_cursor: cursor } });
const info = (value: unknown) => Response.json({ ok: true, channel: value });
const members = (...values: string[]) => Response.json({ ok: true, members: values });

beforeEach(async () => {
  vi.resetAllMocks();
  const testDb = await KyselyPGlite.create();
  db = new Kysely<SlackDatabase>({ dialect: testDb.dialect });
  await bootstrapSlackDatabase(db);
  repo = new SlackRepository(db, { now: () => clock });
  authenticateRuntime.mockResolvedValue(runtime);
  isCurrentMember.mockResolvedValue(true);
  await install("T123");
  await link("T123", "a");
  app = makeApp();
});
afterEach(async () => { await app.shutdownSlack(); await db.destroy(); });

it("verifies a unique workspace for the authenticated non-installer without reading Slack", async () => {
  expect(await read({})).toEqual({ available: true, source: {
    ...runtime, appId: config.appId, teamId: "T123", organizationId, installationGeneration: 1,
    linkCreatedAt: clock.toISOString(), slackUserId: "U123", channels: [],
  } });
  expect(isCurrentMember).toHaveBeenCalledWith({ actorId: ownerId, organizationId });
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("never falls back from an explicit workspace or guesses from multiple linked workspaces", async () => {
  await install("T456");
  expect(await read({ teamId: "T456", channelNames: ["tech"] })).toEqual({ available: false });
  await link("T456", "b");
  expect(await read({ channelNames: ["tech"] })).toEqual({ available: false });
  expect(await read({ teamId: "T456" })).toMatchObject({ available: true, source: { teamId: "T456" } });
  authenticateRuntime.mockResolvedValue({ ownerId: "user_admin", runtimeId: "runtime_admin" });
  expect(await read({ teamId: "T123", channelNames: ["tech"] })).toEqual({ available: false });
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("returns only exact requested channels after completing the scan and checking both memberships", async () => {
  const tech = channel("C123", "tech");
  const legal = channel("G789", "legal", { is_group: true, is_channel: false, is_private: true });
  fetchImpl.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer xoxb-fixture");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    if (url.pathname === "/api/conversations.list") {
      expect(init?.method).toBe("GET");
      expect(url.searchParams.get("types")).toBe("public_channel,private_channel");
      expect(url.searchParams.get("exclude_archived")).toBe("true");
      return url.searchParams.has("cursor")
        ? Response.json({ ok: true, channels: [legal, channel("C999", "unrequested")] })
        : page([tech], "next");
    }
    const selected = (init?.body as URLSearchParams).get("channel");
    if (url.pathname === "/api/conversations.info") return info([tech, legal].find(item => item.id === selected));
    expect(url.pathname).toBe("/api/conversations.members");
    expect(["C123", "G789"]).toContain(selected);
    return members("U123");
  });
  expect(await read({ teamId: "T123", channelNames: ["Legal", "TECH"] })).toMatchObject({
    available: true, source: { channels: [{ id: "G789", name: "legal" }, { id: "C123", name: "tech" }] },
  });
  expect(fetchImpl).toHaveBeenCalledTimes(6);
});

it.each([
  ["two IDs with the same name", [channel("C123", "tech"), channel("C456", "tech")], ""],
  ["missing requested channel", [channel("C123", "other")], ""],
  ["incomplete cursor scan", [channel("C123", "tech")], "again"],
] as const)("returns no partial selection after %s", async (_case, channels, cursor) => {
  fetchImpl.mockImplementation(async input => {
    expect(new URL(String(input)).pathname).toBe("/api/conversations.list");
    return page(channels, cursor);
  });
  expect(await read({ channelNames: ["tech"] })).toEqual({ available: false });
  expect(fetchImpl.mock.calls.length).toBeLessThanOrEqual(5);
});

it("checks the remaining cursor pages even if it already found every requested name", async () => {
  fetchImpl.mockResolvedValueOnce(page([channel("C123", "tech")], "next"))
    .mockResolvedValueOnce(page([channel("C456", "tech")]));
  expect(await read({ channelNames: ["tech"] })).toEqual({ available: false });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it.each([
  ["provider error", () => new Response("Internal Slack diagnostic", { status: 429 })],
  ["incomplete page without a cursor", () => Response.json({ ok: true, channels: [channel("C123", "tech")], has_more: true })],
] as const)("fails closed on a %s without forwarding its response", async (_case, responseFixture) => {
  fetchImpl.mockResolvedValueOnce(responseFixture());
  const response = await request({ channelNames: ["tech"] });
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "Slack unavailable" });
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it("fails closed when the request is aborted while waiting for Slack", async () => {
  const controller = new AbortController();
  fetchImpl.mockImplementationOnce(async (_input, init) => {
    controller.abort();
    expect(init?.signal?.aborted).toBe(true);
    return page([channel("C123", "tech")]);
  });
  const response = await app.request("/internal/slack/workspace-source", {
    method: "POST", body: JSON.stringify({ channelNames: ["tech"] }), signal: controller.signal,
  });
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "Slack unavailable" });
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it.each([
  ["app absent", { is_member: false }], ["external Slack Connect", { is_ext_shared: true }],
  ["external sharing pending", { is_pending_ext_shared: true }], ["archive", { is_archived: true }],
  ["group DM", { is_mpim: true }], ["rename", { name: "different" }],
] as const)("rejects an ineligible current conversation after %s", async (_case, changes) => {
  fetchImpl.mockResolvedValueOnce(page([channel("C123", "tech")]))
    .mockResolvedValueOnce(info(channel("C123", "tech", changes)));
  expect(await read({ channelNames: ["tech"] })).toEqual({ available: false });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it("requires the linked Slack user to still be a member of the channel", async () => {
  fetchImpl.mockResolvedValueOnce(page([channel("C123", "tech")]))
    .mockResolvedValueOnce(info(channel("C123", "tech"))).mockResolvedValueOnce(members("U456"));
  expect(await read({ channelNames: ["tech"] })).toEqual({ available: false });
});

it.each(["unlinked", "reinstalled", "left the organization", "changed runtime", "linked another workspace"] as const)(
  "withholds metadata if the caller %s while Slack is answering", async change => {
    fetchImpl.mockResolvedValueOnce(page([channel("C123", "tech")]))
      .mockResolvedValueOnce(info(channel("C123", "tech")))
      .mockImplementationOnce(async () => {
        if (change === "unlinked") await repo.removeLink(config.appId, "T123", ownerId);
        if (change === "reinstalled") await install("T123");
        if (change === "left the organization") isCurrentMember.mockResolvedValue(false);
        if (change === "changed runtime") authenticateRuntime.mockResolvedValue({ ...runtime, runtimeId: "runtime_replacement" });
        if (change === "linked another workspace") {
          await install("T456");
          await link("T456", "b");
        }
        return members("U123");
      });
    expect(await read({ channelNames: ["tech"] })).toEqual({ available: false });
  },
);

it("rejects caller authority fields, malformed names, and unauthenticated requests", async () => {
  for (const input of [{ ownerId: "user_admin" }, { channelNames: ["tech", "TECH"] }, { channelNames: ["#tech"] }]) {
    expect((await request(input)).status).toBe(400);
  }
  authenticateRuntime.mockResolvedValue(null);
  expect((await request({ channelNames: ["tech"] })).status).toBe(401);
  expect(fetchImpl).not.toHaveBeenCalled();
});

const verifiedSource = {
  ...runtime, appId: config.appId, teamId: "T123", organizationId, installationGeneration: 1,
  linkCreatedAt: clock.toISOString(), slackUserId: "U123",
};
const registeredSource = { source: verifiedSource, sourceId: "d".repeat(64) };
const workspacePost = (eventId: string, overrides: Record<string, unknown> = {}, valid = true) => {
  const now = clock.getTime() / 1000;
  const body = JSON.stringify({ type: "event_callback", api_app_id: config.appId, team_id: "T123", event_id: eventId,
    event: { type: "message", user: "U456", user_team: "T123", channel: "G123", channel_type: "group",
      ts: `${now - 1}.123`, thread_ts: `${now - 2}.123`, text: "Release notes from an ordinary reply.", ...overrides },
  });
  const signature = createHmac("sha256", config.signingSecret).update(`v0:${now}:${body}`).digest("hex");
  return app.request("/webhooks/slack/events", {
    method: "POST", body, headers: { "content-type": "application/json", "x-slack-request-timestamp": String(now),
      "x-slack-signature": `v0=${valid ? signature : "a".repeat(64)}` },
  });
};
const workspaceInfo = () => info(channel("G123", "release", { is_channel: false, is_group: true }));

it("registers the exact owner and only replaces a retired subscription runtime", async () => {
  const dispatchWorkspace = vi.fn();
  const workspaceRuntimeCurrent = vi.fn<NonNullable<SlackAppRouteOptions["workspaceRuntimeCurrent"]>>().mockResolvedValue(true);
  await app.shutdownSlack();
  app = makeApp({ dispatchWorkspace, workspaceRuntimeCurrent, now: () => clock });
  const register = async (input = registeredSource) => (await request(input, "workspace-subscription")).json();
  for (const mismatch of [
    { runtimeId: "runtime_replaced" }, { ownerId: "user_admin" }, { appId: "A456" }, { teamId: "T456" },
    { organizationId: "org_other" }, { installationGeneration: 2 }, { slackUserId: "U456" },
    { linkCreatedAt: new Date(clock.getTime() + 1000).toISOString() },
  ]) {
    expect(await register({ ...registeredSource, source: { ...verifiedSource, ...mismatch } }))
      .toEqual({ available: false });
  }
  isCurrentMember.mockResolvedValueOnce(false);
  for (const available of [false, true, true]) expect(await register()).toEqual({ available });
  const replacement = { sourceId: "e".repeat(64), source: { ...verifiedSource, runtimeId: "runtime_replaced" } };
  authenticateRuntime.mockResolvedValue({ ownerId, runtimeId: replacement.source.runtimeId });
  expect(await register(replacement)).toEqual({ available: false });
  expect(await repo.hasWorkspaceSubscription(registeredSource)).toBe(true);
  workspaceRuntimeCurrent.mockImplementation(async source => source.runtimeId === replacement.source.runtimeId);
  expect(await register(replacement)).toEqual({ available: true });
  expect(await repo.hasWorkspaceSubscription(replacement)).toBe(true);
  expect(await repo.hasWorkspaceSubscription(registeredSource)).toBe(false);
  authenticateRuntime.mockResolvedValue(runtime);
  expect(await register()).toEqual({ available: false });
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(dispatchWorkspace).not.toHaveBeenCalled();
});

it("requires registered source, current app and linked user membership for the exact channel", async () => {
  await app.shutdownSlack();
  app = makeApp({ dispatchWorkspace: vi.fn(), now: () => clock });
  const lookup = () => request({ ...registeredSource, channelId: "G123" }, "workspace-channel-access");
  expect(await (await lookup()).json()).toEqual({ available: false });
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(await (await request(registeredSource, "workspace-subscription")).json()).toEqual({ available: true });
  fetchImpl.mockResolvedValueOnce(workspaceInfo()).mockResolvedValueOnce(members("U456"));
  expect(await (await lookup()).json()).toEqual({ available: false });
  fetchImpl.mockResolvedValueOnce(workspaceInfo()).mockResolvedValueOnce(members("U123"));
  expect(await (await lookup()).json()).toEqual({ available: true });
  fetchImpl.mockResolvedValueOnce(workspaceInfo()).mockImplementationOnce(async () => {
    await repo.removeLink(config.appId, "T123", ownerId);
    return members("U123");
  });
  expect(await (await lookup()).json()).toEqual({ available: false });
});

it("relays a signed ordinary reply once to only a registered authorized home without writeback", async () => {
  const dispatchWorkspace = vi.fn();
  await app.shutdownSlack();
  app = makeApp({ dispatchWorkspace, now: () => clock });
  expect((await workspacePost("EvNone")).status).toBe(200);
  expect(dispatchWorkspace).not.toHaveBeenCalled();
  expect(await (await request(registeredSource, "workspace-subscription")).json()).toEqual({ available: true });
  expect((await workspacePost("EvBad", {}, false)).status).toBe(401);
  expect((await workspacePost("EvForeign", { is_ext_shared: true })).status).toBe(200);
  expect((await workspacePost("EvDirect", { channel_type: "im", channel: "D123" })).status).toBe(200);
  expect(fetchImpl).not.toHaveBeenCalled();
  fetchImpl.mockResolvedValueOnce(workspaceInfo()).mockResolvedValueOnce(members("U456"));
  expect((await workspacePost("EvNotMember")).status).toBe(200);
  expect(dispatchWorkspace).not.toHaveBeenCalled();
  fetchImpl.mockResolvedValueOnce(workspaceInfo()).mockResolvedValueOnce(members("U123", "U456"));
  expect((await workspacePost("EvReply")).status).toBe(200);
  expect((await workspacePost("EvReply")).status).toBe(200);
  expect(dispatchWorkspace).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    workspace: verifiedSource, ownerId, runtimeId: runtime.runtimeId, sourceId: registeredSource.sourceId,
    channelId: "G123", eventId: "EvReply", userId: "U456", text: "Release notes from an ordinary reply.", workspaceOwnerMention: false,
    workspaceCheckedAt: clock.toISOString(),
  }), expect.any(AbortSignal));
  expect(fetchImpl.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    "/api/conversations.info", "/api/conversations.members", "/api/conversations.info", "/api/conversations.members",
  ]);
  expect(await db.selectFrom("slack_reply_intents").selectAll().execute()).toEqual([]);
  expect(await db.selectFrom("slack_reaction_intents").selectAll().execute()).toEqual([]);
  const receipts = await db.selectFrom("slack_event_receipts").selectAll().execute();
  expect(receipts.map(row => [row.event_id, row.state, row.destination_owner_id])).toContainEqual(["workspace:EvReply", "completed", null]);
  expect(JSON.stringify(receipts)).not.toContain("Release notes");
  await install("T123");
  expect((await workspacePost("EvReinstalled")).status).toBe(200);
  expect(dispatchWorkspace).toHaveBeenCalledTimes(1);
});

it("attests genuine owner mentions and keeps edits or own Slack App messages out of workspace dispatch", async () => {
  const dispatchWorkspace = vi.fn();
  await app.shutdownSlack();
  app = makeApp({ dispatchWorkspace, now: () => clock });
  expect(await (await request(registeredSource, "workspace-subscription")).json()).toEqual({ available: true });
  for (const [id, payload] of [
    ["EvOwnApp", { bot_id: "B123", app_id: config.appId, subtype: "bot_message" }],
    ["EvOwnProfile", { bot_id: "B123", bot_profile: { app_id: config.appId }, subtype: "bot_message" }],
    ["EvEdited", { subtype: "message_changed" }],
    ["EvDeleted", { subtype: "message_deleted" }],
  ] as const) expect((await workspacePost(id, payload)).status).toBe(200);
  expect(fetchImpl).not.toHaveBeenCalled();
  const rich = [{ type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "user", user_id: "U123" }] }] }];
  for (const [id, payload, ownerMention] of [
    ["EvQuoted", { text: "> <@U123> copied quote." }, false],
    ["EvCode", { text: "`<@U123>` copied example." }, false],
    ["EvMention", { text: "Please look.", blocks: rich }, true],
    ["EvFile", { text: "Shared release file.", subtype: "file_share" }, false],
    ["EvAppUser", { text: "<@U123> generated notice", app_id: "A456" }, false],
    ["EvNotice", { text: "<@U123> project notice", user: undefined, bot_id: "B456", app_id: "A456", subtype: "bot_message" }, false],
  ] as const) {
    fetchImpl.mockResolvedValueOnce(workspaceInfo()).mockResolvedValueOnce(members("U123"));
    expect((await workspacePost(id, payload)).status).toBe(200);
    const [event] = dispatchWorkspace.mock.lastCall!;
    expect(event).toMatchObject({ eventId: id, workspaceOwnerMention: ownerMention });
    expect(event).not.toHaveProperty("blocks");
    expect(event).not.toHaveProperty("userAuthored");
  }
});

it("enforces capacity across current workspace owners and reuses capacity after explicitly unlinking", async () => {
  await app.shutdownSlack();
  app = makeApp({ dispatchWorkspace: vi.fn(), now: () => clock });
  expect(await (await request(registeredSource, "workspace-subscription")).json()).toEqual({ available: true });
  for (let index = 1; index <= 8; index += 1) {
    const identity = { ownerId: `user_owner_${index}`, runtimeId: `runtime_${index}` };
    const slackUserId = `U20${index}`;
    const hash = String(index).repeat(64);
    await repo.createChallenge({ hash, appId: config.appId, teamId: "T123", slackUserId });
    await repo.completeLink({ hash, actorId: identity.ownerId, organizationId });
    authenticateRuntime.mockResolvedValue(identity);
    const input = { source: { ...verifiedSource, ...identity, slackUserId }, sourceId: hash };
    const result = await request(input, "workspace-subscription");
    expect(result.status).toBe(index === 8 ? 429 : 200);
    if (index === 8) {
      await repo.removeLink(config.appId, "T123", ownerId);
      expect(await (await request(input, "workspace-subscription")).json()).toEqual({ available: true });
    }
  }
  const active = await repo.listWorkspaceSubscriptions((await repo.getInstallation(config.appId, "T123"))!);
  expect(active).toHaveLength(8);
  expect(active.every(row => row.source.ownerId !== ownerId)).toBe(true);
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("protects private-channel text across two registered homes, including a link revoked during the provider check", async () => {
  const dispatchWorkspace = vi.fn();
  await app.shutdownSlack();
  app = makeApp({ dispatchWorkspace, now: () => clock });
  expect(await (await request(registeredSource, "workspace-subscription")).json()).toEqual({ available: true });
  const second = { ownerId: "user_second", runtimeId: "runtime_second" };
  await repo.createChallenge({ hash: "b".repeat(64), appId: config.appId, teamId: "T123", slackUserId: "U222" });
  await repo.completeLink({ hash: "b".repeat(64), actorId: second.ownerId, organizationId });
  authenticateRuntime.mockResolvedValue(second);
  expect(await (await request({ sourceId: "e".repeat(64),
    source: { ...verifiedSource, ...second, slackUserId: "U222" } }, "workspace-subscription")).json()).toEqual({ available: true });
  fetchImpl.mockResolvedValueOnce(workspaceInfo()).mockImplementation(async () => members("U123"));
  expect((await workspacePost("EvPrivate")).status).toBe(200);
  expect(dispatchWorkspace).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ownerId }), expect.any(AbortSignal));
  fetchImpl.mockResolvedValueOnce(workspaceInfo()).mockImplementation(async () => {
    await repo.removeLink(config.appId, "T123", ownerId);
    return members("U123");
  });
  expect((await workspacePost("EvRevoked")).status).toBe(200);
  expect(dispatchWorkspace).toHaveBeenCalledTimes(1);
});

it("does not relay a conversation shared outside the installed workspace even if Slack says it is a member", async () => {
  const dispatchWorkspace = vi.fn();
  await app.shutdownSlack();
  app = makeApp({ dispatchWorkspace, now: () => clock });
  expect(await (await request(registeredSource, "workspace-subscription")).json()).toEqual({ available: true });
  fetchImpl.mockResolvedValueOnce(info(channel("G123", "release", { is_group: true, is_org_shared: true })));
  expect((await workspacePost("EvShared")).status).toBe(200);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(dispatchWorkspace).not.toHaveBeenCalled();
});

it("allows a signed retry after a transient provider failure without acknowledging a partial delivery", async () => {
  const dispatchWorkspace = vi.fn();
  await app.shutdownSlack();
  app = makeApp({ dispatchWorkspace, now: () => clock });
  expect(await (await request(registeredSource, "workspace-subscription")).json()).toEqual({ available: true });
  fetchImpl.mockResolvedValueOnce(new Response(null, { status: 429 }));
  expect((await workspacePost("EvRetry")).status).toBe(503);
  expect(dispatchWorkspace).not.toHaveBeenCalled();
  fetchImpl.mockResolvedValueOnce(workspaceInfo()).mockResolvedValueOnce(members("U123"));
  expect((await workspacePost("EvRetry")).status).toBe(200);
  expect(dispatchWorkspace).toHaveBeenCalledTimes(1);
});

it("delivers enrolled context while an unrelated workspace runtime is stopped", async () => {
  const dispatchContext = vi.fn(), dispatchWorkspace = vi.fn();
  const enrolled = { ownerId: "user_enrolled", runtimeId: "runtime_enrolled", ownerSlackId: "U789" };
  const workspaceRuntimeCurrent = vi.fn<NonNullable<SlackAppRouteOptions["workspaceRuntimeCurrent"]>>().mockResolvedValue(true);
  await repo.createChallenge({ hash: "b".repeat(64), appId: config.appId, teamId: "T123", slackUserId: enrolled.ownerSlackId });
  await repo.completeLink({ hash: "b".repeat(64), actorId: enrolled.ownerId, organizationId });
  await app.shutdownSlack();
  app = makeApp({ now: () => clock, workspaceRuntimeCurrent, dispatchContext, dispatchWorkspace, contextGrant: {
    ...enrolled, appId: config.appId, teamId: "T123", organizationId, scope: "channel", channelId: "C123",
    botId: "bot_12345678", chatId: "chat_12345678", installationGeneration: 1, linkCreatedAt: clock.toISOString(),
  } });
  expect(await (await request(registeredSource, "workspace-subscription")).json()).toEqual({ available: true });
  workspaceRuntimeCurrent.mockRejectedValueOnce(new Error("Workspace runtime stopped"));
  fetchImpl.mockImplementation(async input => new URL(String(input)).pathname === "/api/conversations.info"
    ? info(channel("C123", "release")) : members("U123", "U789"));
  const deliver = () => workspacePost("EvOverlap", { channel: "C123", channel_type: "channel" });
  expect((await deliver()).status).toBe(503);
  expect(dispatchWorkspace).not.toHaveBeenCalled();
  expect(dispatchContext).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ownerId: enrolled.ownerId,
    chatId: "chat_12345678", event: expect.objectContaining({ eventId: "EvOverlap" }) }), expect.any(AbortSignal));
  expect((await deliver()).status).toBe(200);
  expect(dispatchContext).toHaveBeenCalledTimes(1);
  expect(dispatchWorkspace).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ownerId, eventId: "EvOverlap" }), expect.any(AbortSignal));
});
