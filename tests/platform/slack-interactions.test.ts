/**
 * Spec 2795 B2 (R-S4, R-S5, R-X3) through the real Slack app routes on Postgres with a fake Slack API.
 * Outcomes: the checklist is posted once and then edited in place (1.5 s, 40 edits); approval prompts are
 * their own message with requester-only buttons; a non-requester gets an ephemeral denial; a double click
 * decides once; the webhook answers before a slow relay; a relay failure restores the buttons.
 */
import { createHmac } from "node:crypto";
import { Kysely, sql } from "kysely";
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
import type { SlackProgressDatabase } from "../../packages/platform/src/slack/progress-routes.js";
import { SLACK_PROMPT_COPY } from "@matrix-os/contracts";

let clock = new Date("2026-09-30T10:00:00Z");
const config = { appId: "A123", clientId: "123.456", clientSecret: "c".repeat(32), signingSecret: "s".repeat(32), tokenEncryptionKey: Buffer.alloc(32, 42).toString("base64"), publicBaseUrl: "https://app.matrix-os.com" };
let db: Kysely<SlackDatabase>;
let repo: SlackRepository;
let app: ReturnType<typeof createSlackAppRoutes>;
const api = { exchangeCode: vi.fn(), postMessage: vi.fn(), replies: vi.fn(), history: vi.fn(), addReaction: vi.fn(), conversationInfo: vi.fn(),
  updateMessage: vi.fn(), postEphemeral: vi.fn() };
const relay = vi.fn();
const key = { appId: "A123", teamId: "T123", eventId: "Ev1" };
const prompt = { kind: "approval" as const, chatId: "chat_1", runId: "run_1", approvalId: "approval_1", summary: "Book a table for two at 7pm?" };

beforeEach(async () => {
  clock = new Date("2026-09-30T10:00:00Z");
  vi.resetAllMocks();
  const instance = await KyselyPGlite.create();
  db = new Kysely<SlackDatabase>({ dialect: instance.dialect });
  await migrateMessagingV2(db as never);
  await bootstrapSlackDatabase(db);
  repo = new SlackRepository(db, { now: () => clock });
  await repo.saveInstallation({ appId: "A123", teamId: "T123", organizationId: "org_1", installedBy: "user_admin", botUserId: "UBOT",
    encryptedBotToken: encryptSlackToken("xoxb-secret", config.tokenEncryptionKey, "A123:T123") });
  await repo.createChallenge({ hash: "f".repeat(64), appId: "A123", teamId: "T123", slackUserId: "U123" });
  await repo.completeLink({ hash: "f".repeat(64), actorId: "user_employee", organizationId: "org_1" });
  const claim = await repo.claimEvent(key, "d".repeat(64));
  if (claim.outcome !== "claimed") throw new Error("claim");
  await repo.recordDestination(key, claim.leaseToken, { ownerId: "user_employee", runtimeId: "runtime_1", actorId: "user_employee", slackUserId: "U123",
    organizationId: "org_1", channelId: "D123", threadTs: "100.000", eventTs: "100.000", scopeId: null, installationGeneration: 1 });
  await repo.settleEvent(key, claim.leaseToken, true);
  let ts = 0;
  api.postMessage.mockImplementation(async () => ({ ts: `200.00000${++ts}` }));
  api.updateMessage.mockResolvedValue(undefined);
  api.postEphemeral.mockResolvedValue(undefined);
  const v2 = db as unknown as Kysely<SlackMessagingV2Database>;
  app = createSlackAppRoutes({ config, repository: repo, api, resolveActor: async () => null, now: () => clock,
    resolveDestination: async () => ({ ownerId: "user_employee", runtimeId: "runtime_1" }), requireOrgAdmin: async () => false, isCurrentMember: async () => true,
    authorizeChannelBinding: async () => true, authenticateRuntime: async () => ({ ownerId: "user_employee" }), authorizeReply: async () => true, dispatch: vi.fn(),
    messaging: { gate: createMessagingFeatureGate({ env: { MATRIX_FLAGS: "all" } }), routeSettings: new SlackRouteSettingsRepository(v2, { now: () => clock }),
      replay: new SlackReplayStore(v2, loadMessagingPayloadKeys({}, config.tokenEncryptionKey)), db: db as unknown as Kysely<SlackProgressDatabase>, relayDecision: relay } });
});
afterEach(async () => { await app.shutdownSlack(); await db.destroy(); });

const progress = (body: object) => app.request("/internal/slack/progress", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ teamId: "T123", eventId: "Ev1", ...body }) });
const items = (done: boolean) => [{ label: "Read your request", done: true }, { label: "Working on it", done }];
function click(user: string, actionId: string) {
  const body = new URLSearchParams({ payload: JSON.stringify({ type: "block_actions", api_app_id: "A123", team: { id: "T123" }, user: { id: user },
    channel: { id: "D123" }, actions: [{ action_id: actionId }] }) }).toString();
  const timestamp = String(Math.floor(clock.getTime() / 1000));
  return app.request("/webhooks/slack/interactions", { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded",
    "x-slack-request-timestamp": timestamp, "x-slack-signature": `v0=${createHmac("sha256", config.signingSecret).update(`v0:${timestamp}:${body}`).digest("hex")}` } });
}
async function postPrompt(): Promise<string> {
  expect((await progress({ items: items(false), prompt })).status).toBe(200);
  const call = api.postMessage.mock.calls.find((args) => args[0].blocks);
  return call![0].blocks[1].elements[0].action_id as string;
}

describe("Slack progress checklist (R-S4)", () => {
  it("posts once, then edits in place at most every 1.5 s and 40 times", async () => {
    expect(await (await progress({ items: items(false) })).json()).toEqual({ status: "posted" });
    expect(await (await progress({ items: items(true) })).json()).toEqual({ status: "throttled" });
    for (let edit = 0; edit < 40; edit++) {
      clock = new Date(clock.getTime() + 1_500);
      expect(await (await progress({ items: items(edit % 2 === 0) })).json()).toEqual({ status: "updated" });
    }
    clock = new Date(clock.getTime() + 1_500);
    expect(await (await progress({ items: items(true) })).json()).toEqual({ status: "capped" });
    expect(api.postMessage).toHaveBeenCalledTimes(1);
    expect(api.postMessage.mock.calls[0]![0]).toMatchObject({ channelId: "D123", threadTs: "100.000", text: "✓ Read your request\n○ Working on it" });
    expect(api.updateMessage).toHaveBeenCalledTimes(40);
  });

  it("removes checklists after 7 days and on workspace removal (Greptile #4147)", async () => {
    await progress({ items: items(false) });
    const v2 = db as unknown as Kysely<SlackMessagingV2Database>;
    const settings = new SlackRouteSettingsRepository(v2, { now: () => clock });
    const rows = async () => Number((await sql<{ n: string }>`SELECT count(*)::text AS n FROM slack_progress_messages`.execute(v2)).rows[0]!.n);
    expect(await rows()).toBe(1);
    await settings.sweepNotices();
    expect(await rows()).toBe(1);
    clock = new Date(clock.getTime() + 7 * 86_400_000 + 1);
    await settings.sweepNotices();
    expect(await rows()).toBe(0);
    await progress({ items: items(false) });
    await settings.purgeWorkspace("A123", "T123");
    expect(await rows()).toBe(0);
  });

  it("refuses a computer that does not own the request", async () => {
    await app.shutdownSlack();
    const v2 = db as unknown as Kysely<SlackMessagingV2Database>;
    app = createSlackAppRoutes({ config, repository: repo, api, resolveActor: async () => null, now: () => clock,
      resolveDestination: async () => ({ ownerId: "x", runtimeId: "r" }), requireOrgAdmin: async () => false, isCurrentMember: async () => true,
      authorizeChannelBinding: async () => true, authenticateRuntime: async () => ({ ownerId: "user_other" }), authorizeReply: async () => true, dispatch: vi.fn(),
      messaging: { gate: createMessagingFeatureGate({ env: { MATRIX_FLAGS: "all" } }), routeSettings: new SlackRouteSettingsRepository(v2), replay: new SlackReplayStore(v2, loadMessagingPayloadKeys({}, config.tokenEncryptionKey)),
        db: db as unknown as Kysely<SlackProgressDatabase>, relayDecision: relay } });
    expect((await progress({ items: items(false) })).status).toBe(403);
    expect(api.postMessage).not.toHaveBeenCalled();
  });
});

describe("Requester-only approvals (R-S5, R-X3)", () => {
  it("posts the prompt as its own message with buttons and the requester-only hint", async () => {
    const actionId = await postPrompt();
    expect(actionId).toMatch(/^mx:approve:[A-Za-z0-9_-]{43}$/);
    const blocks = api.postMessage.mock.calls.find((args) => args[0].blocks)![0].blocks;
    expect(JSON.stringify(blocks)).toContain(SLACK_PROMPT_COPY.requesterOnly);
    // A repeated progress call never posts a second prompt for the same approval.
    clock = new Date(clock.getTime() + 2_000);
    await progress({ items: items(false), prompt });
    expect(api.postMessage.mock.calls.filter((args) => args[0].blocks)).toHaveLength(1);
  });

  it("denies anyone but the requester with an ephemeral note and decides nothing", async () => {
    const actionId = await postPrompt();
    expect((await click("U999", actionId)).status).toBe(200);
    await app.shutdownSlack();
    expect(relay).not.toHaveBeenCalled();
    expect(api.postEphemeral).toHaveBeenCalledWith(expect.objectContaining({ userId: "U999", text: SLACK_PROMPT_COPY.denied }));
  });

  it("answers 200 before a slow relay, decides once on a double click, and edits only after the owner confirms", async () => {
    const actionId = await postPrompt();
    let finish!: (value: "applied") => void;
    relay.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const first = await click("U123", actionId);
    expect(first.status).toBe(200);
    expect(await (await click("U123", actionId)).status).toBe(200);
    await vi.waitFor(() => expect(relay).toHaveBeenCalledTimes(1));
    expect(relay.mock.calls[0]![0]).toMatchObject({ ownerId: "user_employee", chatId: "chat_1", runId: "run_1", approvalId: "approval_1", decision: "approve" });
    expect(api.updateMessage).not.toHaveBeenCalledWith(expect.objectContaining({ text: SLACK_PROMPT_COPY.approved }));
    expect(api.postEphemeral).toHaveBeenCalledWith(expect.objectContaining({ userId: "U123", text: SLACK_PROMPT_COPY.alreadyDecided }));
    finish("applied");
    await app.shutdownSlack();
    expect(api.updateMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: SLACK_PROMPT_COPY.approved }));
  });

  it("restores the buttons after a relay failure, and a retry then decides", async () => {
    const actionId = await postPrompt();
    relay.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce("applied");
    await click("U123", actionId);
    await vi.waitFor(() => expect(api.updateMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: SLACK_PROMPT_COPY.relayFailed, blocks: expect.any(Array) })));
    await click("U123", actionId);
    await app.shutdownSlack();
    expect(relay).toHaveBeenCalledTimes(2);
    expect(api.updateMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: SLACK_PROMPT_COPY.approved }));
  });

  it("rejects an unsigned click", async () => {
    const body = "payload=%7B%7D";
    const response = await app.request("/webhooks/slack/interactions", { method: "POST", body, headers: { "x-slack-request-timestamp": "1", "x-slack-signature": "v0=00" } });
    expect(response.status).toBe(401);
  });
});
