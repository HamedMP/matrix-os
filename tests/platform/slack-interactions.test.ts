/**
 * Spec 2795 B2 (R-S4, R-S5, R-X3) through the real Slack app routes on Postgres with a fake Slack API.
 * Outcomes: the checklist is posted once and then edited in place (1.5 s, 40 edits); approval prompts are
 * their own message with requester-only buttons; a non-requester gets an ephemeral denial; a double click
 * decides once; the webhook answers before a slow relay; the original buttons survive a relay failure.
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
import { createSlackInteractionRoutes } from "../../packages/platform/src/slack/interaction-routes.js";
import { SLACK_PROMPT_COPY } from "@matrix-os/contracts";
import { SlackSpendRepository, type SlackSpendDatabase } from "../../packages/platform/src/slack/spend.js";

let clock = new Date("2026-09-30T10:00:00Z");
const config = { appId: "A123", clientId: "123.456", clientSecret: "c".repeat(32), signingSecret: "s".repeat(32), tokenEncryptionKey: Buffer.alloc(32, 42).toString("base64"), publicBaseUrl: "https://app.matrix-os.com" };
let db: Kysely<SlackDatabase>;
let repo: SlackRepository;
let app: ReturnType<typeof createSlackAppRoutes>;
let scopedRuntimeId: string | null;
let spend: SlackSpendRepository;
const api = { exchangeCode: vi.fn(), postMessage: vi.fn(), replies: vi.fn(), history: vi.fn(), addReaction: vi.fn(), conversationInfo: vi.fn(),
  updateMessage: vi.fn(), postEphemeral: vi.fn() };
const relay = vi.fn();
const key = { appId: "A123", teamId: "T123", eventId: "Ev1" };
const prompt = { kind: "approval" as const, allowedDecisions: ["approve", "decline"], chatId: "chat_1", runId: "run_1", approvalId: "approval_1", summary: "Book a table for two at 7pm?" };

beforeEach(async () => {
  clock = new Date("2026-09-30T10:00:00Z");
  scopedRuntimeId = "runtime_1";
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
  const link = await repo.getLink(key.appId, key.teamId, "U123");
  if (!link) throw new Error("Expected a confirmed employee link");
  const claim = await repo.claimEvent(key, "d".repeat(64));
  if (claim.outcome !== "claimed") throw new Error("claim");
  await repo.recordDestination(key, claim.leaseToken, { ownerId: "user_employee", runtimeId: "runtime_1", actorId: "user_employee", slackUserId: "U123",
    organizationId: "org_1", channelId: "D123", threadTs: "100.000", eventTs: "100.000", scopeId: null, installationGeneration: 1, linkGeneration: link.generation });
  await repo.settleEvent(key, claim.leaseToken, true);
  let ts = 0;
  api.postMessage.mockImplementation(async () => ({ ts: `200.00000${++ts}` }));
  api.updateMessage.mockResolvedValue(undefined);
  api.postEphemeral.mockResolvedValue(undefined);
  api.conversationInfo.mockResolvedValue({ isExternalShared: false, canAccess: true });
  const v2 = db as unknown as Kysely<SlackMessagingV2Database>;
  spend = new SlackSpendRepository(db as unknown as Kysely<SlackSpendDatabase>, { now: () => clock });
  app = createSlackAppRoutes({ config, repository: repo, api, resolveActor: async () => null, now: () => clock,
    resolveDestination: async () => ({ ownerId: "user_employee", runtimeId: "runtime_1" }), requireOrgAdmin: async () => false, isCurrentMember: async () => true,
    authorizeChannelBinding: async () => true, authorizeReply: async () => true, dispatch: vi.fn(),
    authenticateScopedRuntime: async () => scopedRuntimeId ? { ownerId: "user_employee", runtimeId: scopedRuntimeId } : null,
    messaging: { spend, gate: createMessagingFeatureGate({ env: { MATRIX_FLAGS: "all" } }), routeSettings: new SlackRouteSettingsRepository(v2, { now: () => clock }),
      replay: new SlackReplayStore(v2, loadMessagingPayloadKeys({}, config.tokenEncryptionKey)), db: db as unknown as Kysely<SlackProgressDatabase>, relayDecision: relay } });
});
afterEach(async () => { await app.shutdownSlack(); await db.destroy(); });

const progress = (body: object) => app.request("/internal/slack/progress", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ teamId: "T123", eventId: "Ev1", ...body }) });
const items = (done: boolean) => [{ label: "Read your request", done: true }, { label: "Working on it", done }];
function click(user: string, actionId: string, target: { request: typeof app.request } = app) {
  const body = new URLSearchParams({ payload: JSON.stringify({ type: "block_actions", api_app_id: "A123", team: { id: "T123" }, user: { id: user },
    channel: { id: "D123" }, actions: [{ action_id: actionId }] }) }).toString();
  const timestamp = String(Math.floor(clock.getTime() / 1000));
  return target.request("/webhooks/slack/interactions", { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded",
    "x-slack-request-timestamp": timestamp, "x-slack-signature": `v0=${createHmac("sha256", config.signingSecret).update(`v0:${timestamp}:${body}`).digest("hex")}` } });
}
async function postPrompt(approvalId = prompt.approvalId): Promise<string> {
  expect((await progress({ items: items(false), prompt: { ...prompt, approvalId } })).status).toBe(200);
  const calls = api.postMessage.mock.calls.filter((args) => args[0].blocks);
  return calls.at(-1)![0].blocks[1].elements[0].action_id as string;
}
/** A second platform process on the same database: what runs after a restart, or beside a busy instance. */
function worker(extra: { relayCapacity?: number; gate?: ReturnType<typeof createMessagingFeatureGate> } = {}) {
  return createSlackInteractionRoutes({ config, repository: repo, api, resolveActor: async () => null, now: () => clock,
    resolveDestination: async () => ({ ownerId: "user_employee", runtimeId: "runtime_1" }), requireOrgAdmin: async () => false, isCurrentMember: async () => true,
    authorizeChannelBinding: async () => true, authorizeReply: async () => true, dispatch: vi.fn(),
    db: db as unknown as Kysely<SlackProgressDatabase>, relayDecision: relay, gate: createMessagingFeatureGate({ env: { MATRIX_FLAGS: "all" } }), ...extra });
}
const prompts = () => sql<{ approval_id: string; state: string; decision: string | null }>`SELECT approval_id, state, decision FROM slack_interaction_prompts ORDER BY approval_id`.execute(db).then((result) => result.rows);
async function linkAs(actorId: string, hash: string) {
  await repo.createChallenge({ hash: hash.repeat(64), appId: "A123", teamId: "T123", slackUserId: "U123" });
  await repo.completeLink({ hash: hash.repeat(64), actorId, organizationId: "org_1" });
}

describe("Slack progress checklist (R-S4)", () => {
  it("binds progress and spend to the exact receipt runtime", async () => {
    const settle = () => app.request("/internal/slack/spend", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ teamId: key.teamId, eventId: key.eventId, microusd: null }) });
    scopedRuntimeId = null;
    expect(await Promise.all([progress({ items: items(false) }), settle()]).then((responses) => responses.map(({ status }) => status))).toEqual([401, 401]);
    scopedRuntimeId = "runtime_2";
    expect(await Promise.all([progress({ items: items(false) }), settle()]).then((responses) => responses.map(({ status }) => status))).toEqual([403, 403]);
    expect(api.postMessage).not.toHaveBeenCalled();
    scopedRuntimeId = "runtime_1";
    expect((await settle()).status).toBe(200);
  });

  it("checks the live audience after the posting claim and can retry a blocked checklist", async () => {
    api.conversationInfo.mockImplementationOnce(async () => {
      expect((await sql`SELECT state FROM slack_progress_messages`.execute(db)).rows).toEqual([{ state: "posting" }]);
      return { isExternalShared: true, canAccess: true };
    });
    expect((await progress({ items: items(false) })).status).toBe(403);
    expect(api.postMessage).not.toHaveBeenCalled();
    expect(await (await progress({ items: items(false) })).json()).toEqual({ status: "posted" });
    clock = new Date(clock.getTime() + 1_500);
    api.conversationInfo.mockResolvedValueOnce({ isExternalShared: false, canAccess: false });
    expect((await progress({ items: items(true) })).status).toBe(403);
    expect(api.updateMessage).not.toHaveBeenCalled();
  });

  it("rechecks the runtime and suppresses an approval prompt when authority changes during the audience lookup", async () => {
    api.conversationInfo.mockImplementationOnce(async () => {
      scopedRuntimeId = null;
      return { isExternalShared: false, canAccess: true };
    });
    expect((await progress({ items: items(false), prompt })).status).toBe(403);
    expect(api.postMessage).not.toHaveBeenCalled();
    scopedRuntimeId = "runtime_1";
    await postPrompt();
  });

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
      authorizeChannelBinding: async () => true, authorizeReply: async () => true, dispatch: vi.fn(),
      authenticateScopedRuntime: async () => ({ ownerId: "user_other", runtimeId: "runtime_1" }),
      messaging: { gate: createMessagingFeatureGate({ env: { MATRIX_FLAGS: "all" } }), routeSettings: new SlackRouteSettingsRepository(v2), replay: new SlackReplayStore(v2, loadMessagingPayloadKeys({}, config.tokenEncryptionKey)),
        db: db as unknown as Kysely<SlackProgressDatabase>, relayDecision: relay } });
    expect((await progress({ items: items(false) })).status).toBe(403);
    expect(api.postMessage).not.toHaveBeenCalled();
  });
});

describe("Requester-only approvals (R-S5, R-X3)", () => {
  it("offers only the canonical decision and leaves the prompt available after an unsupported click",async()=>{
    expect((await progress({items:items(false),prompt:{...prompt,allowedDecisions:["decline"]}})).status).toBe(200);
    const buttons=api.postMessage.mock.calls.find(args=>args[0].blocks)?.[0].blocks[1].elements;
    expect(buttons.map((button:{text:{text:string}})=>button.text.text)).toEqual(["Decline"]);
    const actionId=buttons[0].action_id;
    await click("U123",actionId.replace("mx:decline:","mx:approve:"));
    expect(await prompts()).toEqual([{approval_id:prompt.approvalId,state:"pending",decision:null}]);
    expect(relay).not.toHaveBeenCalled();
    await app.shutdownSlack();
    expect(api.postEphemeral).toHaveBeenCalledWith(expect.objectContaining({
      channelId: "D123", userId: "U123", text: expect.stringContaining("/open?chat=chat_1"),
    }));
  });
  it("links a proof-bound approval to its Matrix Chat without a decision button",async()=>{
    expect((await progress({items:items(false),prompt:{...prompt,allowedDecisions:[]}})).status).toBe(200);
    const buttons=api.postMessage.mock.calls.find(args=>args[0].blocks)?.[0].blocks[1].elements;
    expect(buttons).toEqual([expect.objectContaining({url:expect.stringContaining("/open?chat=chat_1")})]);
    expect(relay).not.toHaveBeenCalled();
  });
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

  it("posts an unsent approval on a later poll after the posting claim fails", async () => {
    await sql`CREATE FUNCTION fail_prompt_claim() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.message_ts IS NULL AND NEW.message_ts IS NULL THEN RAISE EXCEPTION 'platform stopped before posting'; END IF;
        RETURN NEW;
      END $$`.execute(db);
    await sql`CREATE TRIGGER fail_prompt_claim BEFORE UPDATE ON slack_interaction_prompts FOR EACH ROW EXECUTE FUNCTION fail_prompt_claim()`.execute(db);
    const first = await progress({ items: items(false), prompt });
    expect(first.status).toBeGreaterThanOrEqual(500);
    expect(api.postMessage.mock.calls.filter(([input]) => input.blocks)).toHaveLength(0);
    await sql`DROP TRIGGER fail_prompt_claim ON slack_interaction_prompts`.execute(db);
    await postPrompt();
    expect(api.postMessage.mock.calls.filter(([input]) => input.blocks)).toHaveLength(1);
  });

  it("reconciles an approval Slack posted before the HTTP response was lost", async () => {
    api.postMessage.mockImplementationOnce(async (input) => {
      api.replies.mockResolvedValue({ messages: [{ ts: "210.000", user: "UBOT", text: input.text,
        actionIds: input.blocks[1].elements.map((element: { action_id: string }) => element.action_id) }], hasMore: false });
      throw new Error("response lost");
    });
    expect((await progress({ items: items(false), prompt })).status).toBe(503);
    clock = new Date(clock.getTime() + 60_000);
    await postPrompt();
    expect(api.postMessage.mock.calls.filter(([input]) => input.blocks)).toHaveLength(1);
    expect((await sql`SELECT message_ts FROM slack_interaction_prompts`.execute(db)).rows).toEqual([{ message_ts: "210.000" }]);
  });

  it.each(["miss", "unavailable"])("sends a private Chat handoff after an interrupted prompt post and lookup %s", async (lookup) => {
    api.postMessage.mockRejectedValueOnce(new Error("worker stopped before calling Slack"));
    expect((await progress({ items: items(false), prompt })).status).toBe(503);
    expect((await sql`SELECT post_state, message_ts FROM slack_interaction_prompts`.execute(db)).rows)
      .toEqual([{ post_state: "posting", message_ts: null }]);
    api.postMessage.mockClear();
    if (lookup === "miss") api.replies.mockResolvedValue({ messages: [], hasMore: false });
    else api.replies.mockRejectedValue(new Error("Slack thread lookup unavailable"));
    clock = new Date(clock.getTime() + 60_000);

    expect((await progress({ items: items(false), prompt })).status).toBe(200);
    expect(api.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      channelId: "U123",
      blocks: [{ type: "actions", elements: [expect.objectContaining({ type: "button", url: "https://app.matrix-os.com/open?chat=chat_1" })] }],
    }));
    expect((await sql`SELECT post_state, message_ts FROM slack_interaction_prompts`.execute(db)).rows)
      .toEqual([{ post_state: "posted", message_ts: null }]);
    clock = new Date(clock.getTime() + 60_000);
    expect((await progress({ items: items(false), prompt })).status).toBe(200);
    expect(api.postMessage.mock.calls.filter(([input]) => input.channelId === "U123")).toHaveLength(1);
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
    expect(api.updateMessage).not.toHaveBeenCalled();
    expect(api.postEphemeral).toHaveBeenCalledWith(expect.objectContaining({ userId: "U123", text: SLACK_PROMPT_COPY.working }));
    expect(api.postEphemeral).toHaveBeenCalledWith(expect.objectContaining({ userId: "U123", text: SLACK_PROMPT_COPY.alreadyDecided }));
    finish("applied");
    await app.shutdownSlack();
    expect(api.updateMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: SLACK_PROMPT_COPY.approved }));
  });

  it("keeps the original buttons after a relay failure, and a retry then decides", async () => {
    const actionId = await postPrompt();
    relay.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce("applied");
    await click("U123", actionId);
    await vi.waitFor(() => expect(api.postEphemeral).toHaveBeenCalledWith(expect.objectContaining({ userId: "U123", text: SLACK_PROMPT_COPY.relayFailed })));
    expect(api.updateMessage).not.toHaveBeenCalled();
    expect(await prompts()).toEqual([{ approval_id: "approval_1", state: "deciding", decision: "approve" }]);
    await click("U123", actionId.replace("mx:approve:", "mx:decline:"));
    expect(relay).toHaveBeenCalledTimes(1);
    await click("U123", actionId);
    await app.shutdownSlack();
    expect(relay).toHaveBeenCalledTimes(2);
    expect(api.updateMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: SLACK_PROMPT_COPY.approved }));
  });

  // Codex P0-4. Fault: an old button authorizing an action after the requester disconnected Slack.
  it("preserves the recorded choice when an unlinked requester click cannot relay", async () => {
    const actionId = await postPrompt();
    await repo.removeLink("A123", "T123", "user_employee");
    expect((await click("U123", actionId)).status).toBe(200);
    await vi.waitFor(() => expect(api.postEphemeral).toHaveBeenCalledWith(expect.objectContaining({ userId: "U123", text: SLACK_PROMPT_COPY.denied })));
    expect(relay).not.toHaveBeenCalled();
    expect(await prompts()).toEqual([{ approval_id: "approval_1", state: "deciding", decision: "approve" }]);
  });

  it("denies an approval when the requester unlinks during the Slack working notice", async () => {
    const actionId = await postPrompt();
    relay.mockResolvedValue("applied");
    api.postEphemeral.mockImplementationOnce(async () => {
      await repo.removeLink("A123", "T123", "user_employee");
    });
    expect((await click("U123", actionId)).status).toBe(200);
    await app.shutdownSlack();
    expect(relay).not.toHaveBeenCalled();
    expect(await prompts()).toEqual([{ approval_id: "approval_1", state: "deciding", decision: "approve" }]);
  });

  it("does not relay when the Slack user is now linked to a different Matrix account", async () => {
    const actionId = await postPrompt();
    await repo.removeLink("A123", "T123", "user_employee");
    await linkAs("user_other", "e");
    await click("U123", actionId);
    await vi.waitFor(() => expect(api.postEphemeral).toHaveBeenCalledWith(expect.objectContaining({ userId: "U123", text: SLACK_PROMPT_COPY.denied })));
    expect(relay).not.toHaveBeenCalled();
  });

  it("leaves an expired decision queued when the Slack child flag is off", async () => {
    const actionId = await postPrompt();
    const paused = worker({ relayCapacity: 0 });
    await click("U123", actionId, paused);
    clock = new Date(clock.getTime() + 31_000);
    const disabled = worker({ gate: createMessagingFeatureGate({ env: { MATRIX_FLAGS: "all,-messaging_slack_routes" } }) });
    relay.mockResolvedValue("applied");
    await disabled.recoverInteractions();
    expect(relay).not.toHaveBeenCalled();
    expect(await prompts()).toEqual([{ approval_id: "approval_1", state: "deciding", decision: "approve" }]);
    await Promise.all([paused.shutdown(), disabled.shutdown()]);
  });

  // Codex P1-4. Fault: a decision acknowledged with 200 and then lost when the process restarts.
  it.each(["applied", "open_chat"] as const)("recovers a predecessor approval using its canonical status (%s)", async outcome => {
    await postPrompt();
    await sql`UPDATE slack_interaction_prompts SET state='deciding', decision='approve',
      lease_until=${clock}, allowed_decisions=NULL`.execute(db);
    relay.mockResolvedValue(outcome);
    if (outcome === "open_chat") api.postMessage.mockRejectedValueOnce(new Error("Slack unavailable"));
    const restarted = worker();
    try {
      await restarted.recoverInteractions();
      expect(relay).toHaveBeenLastCalledWith(expect.objectContaining({ decision: "approve", lookupOnly: true }));
      if (outcome === "open_chat") {
        expect((await prompts())[0]?.state).toBe("deciding");
        expect(api.updateMessage).not.toHaveBeenCalledWith(expect.objectContaining({ text: "Review this approval in Matrix." }));
        clock = new Date(clock.getTime() + 31_000);
        await restarted.recoverInteractions();
        expect(api.postMessage).toHaveBeenCalledWith(expect.objectContaining({ channelId: "U123", text: expect.stringContaining("/open?chat=") }));
      }
      expect((await prompts())[0]?.state).toBe("decided");
    } finally { await restarted.shutdown(); }
  });

  it("reconciles a repeat requester click on a prior approval claim without sending a stale link", async () => {
    const actionId = await postPrompt();
    await sql`UPDATE slack_interaction_prompts SET state='deciding', decision='approve',
      lease_until=${clock}, allowed_decisions=NULL`.execute(db);
    relay.mockResolvedValue("applied");
    expect((await click("U123", actionId)).status).toBe(200);
    await app.shutdownSlack();
    expect(relay).toHaveBeenCalledWith(expect.objectContaining({ decision:"approve", lookupOnly:true }));
    expect(api.updateMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text:SLACK_PROMPT_COPY.approved }));
    expect(api.postEphemeral).not.toHaveBeenCalledWith(expect.objectContaining({ text:expect.stringContaining("/open?chat=") }));
  });

  it("relays a claimed decision after a restart, exactly once", async () => {
    const actionId = await postPrompt();
    let finish!: (value: "applied") => void;
    relay.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    expect((await click("U123", actionId)).status).toBe(200);
    await vi.waitFor(() => expect(relay).toHaveBeenCalledTimes(1));
    // The first process never settles. After the lease, a recovering process relays the stored decision.
    clock = new Date(clock.getTime() + 31_000);
    relay.mockResolvedValue("applied");
    const restarted = worker();
    await restarted.recoverInteractions();
    expect(relay).toHaveBeenCalledTimes(2);
    expect(relay.mock.calls[1]![0]).toMatchObject({ approvalId: "approval_1", decision: "approve", ownerId: "user_employee" });
    expect(await prompts()).toEqual([{ approval_id: "approval_1", state: "decided", decision: "approve" }]);
    expect(api.updateMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: SLACK_PROMPT_COPY.approved }));
    await restarted.recoverInteractions();
    expect(relay).toHaveBeenCalledTimes(2);
    finish("applied");
    await restarted.shutdown();
  });

  // Codex P1-4. Fault: an expired relay releasing or settling the claim a newer click now holds.
  it("preserves the first choice through relay expiry and rejects settlement by the old claim", async () => {
    const actionId = await postPrompt();
    const first = Promise.withResolvers<"applied">();
    const second = Promise.withResolvers<"applied">();
    const restarted = worker();
    relay.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    try {
      await click("U123", actionId);
      await vi.waitFor(() => expect(relay).toHaveBeenCalledTimes(1));
      clock = new Date(clock.getTime() + 31_000);
      await click("U123", actionId.replace("mx:approve:", "mx:decline:"));
      expect(await prompts()).toEqual([{ approval_id: "approval_1", state: "deciding", decision: "approve" }]);

      const recovery = restarted.recoverInteractions();
      await vi.waitFor(() => expect(relay).toHaveBeenCalledTimes(2));
      expect(relay.mock.calls[1]![0]).toMatchObject({ approvalId: "approval_1", decision: "approve" });
      first.reject(new Error("late failure"));
      await app.shutdownSlack();
      expect(await prompts()).toEqual([{ approval_id: "approval_1", state: "deciding", decision: "approve" }]);
      expect(api.updateMessage).not.toHaveBeenCalled();
      second.resolve("applied");
      await recovery;
      expect(await prompts()).toEqual([{ approval_id: "approval_1", state: "decided", decision: "approve" }]);
      expect(api.updateMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: SLACK_PROMPT_COPY.approved }));
    } finally {
      first.resolve("applied");
      second.resolve("applied");
      await restarted.shutdown();
    }
  });

  // Codex P1-4. Fault: a click that is claimed and answered 200 while every in-memory relay slot is busy.
  it("keeps a claimed decision when no relay slot is free and relays it from recovery", async () => {
    const first = await postPrompt("approval_1");
    const second = await postPrompt("approval_2");
    const busy = worker({ relayCapacity: 1 });
    let finish!: (value: "applied") => void;
    relay.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    expect((await click("U123", first, busy)).status).toBe(200);
    await vi.waitFor(() => expect(relay).toHaveBeenCalledTimes(1));
    expect((await click("U123", second, busy)).status).toBe(200);
    expect(await prompts()).toEqual([{ approval_id: "approval_1", state: "deciding", decision: "approve" }, { approval_id: "approval_2", state: "deciding", decision: "approve" }]);
    expect(relay).toHaveBeenCalledTimes(1);
    clock = new Date(clock.getTime() + 31_000);
    relay.mockResolvedValue("applied");
    await worker().recoverInteractions();
    expect(relay.mock.calls.map((args) => args[0].approvalId).sort()).toEqual(["approval_1", "approval_1", "approval_2"]);
    expect((await prompts()).map((row) => row.state)).toEqual(["decided", "decided"]);
    finish("applied");
    await busy.shutdown();
  });

  it("keeps the originally posted approval usable when a recovered relay fails and Slack edits are unavailable", async () => {
    const actionId = await postPrompt();
    const interrupted = worker({ relayCapacity: 0 });
    expect((await click("U123", actionId, interrupted)).status).toBe(200);
    await interrupted.shutdown();
    expect(await prompts()).toEqual([{ approval_id: "approval_1", state: "deciding", decision: "approve" }]);
    expect(relay).not.toHaveBeenCalled();
    clock = new Date(clock.getTime() + 31_000);
    api.updateMessage.mockRejectedValue(new Error("Slack edits unavailable"));
    relay.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce("applied");
    const restarted = worker();
    await restarted.recoverInteractions();
    expect(await prompts()).toEqual([{ approval_id: "approval_1", state: "deciding", decision: "approve" }]);
    const provisionalEdits = api.updateMessage.mock.calls.length;
    expect((await click("U123", actionId, restarted)).status).toBe(200);
    await restarted.shutdown();
    expect(await prompts()).toEqual([{ approval_id: "approval_1", state: "decided", decision: "approve" }]);
    expect(relay).toHaveBeenCalledTimes(2);
    expect(provisionalEdits).toBe(0);
  });

  it("rejects an unsigned click", async () => {
    const body = "payload=%7B%7D";
    const response = await app.request("/webhooks/slack/interactions", { method: "POST", body, headers: { "x-slack-request-timestamp": "1", "x-slack-signature": "v0=00" } });
    expect(response.status).toBe(401);
  });
});
