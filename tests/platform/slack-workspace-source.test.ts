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

const request = (input: unknown) => app.request("/internal/slack/workspace-source", {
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
