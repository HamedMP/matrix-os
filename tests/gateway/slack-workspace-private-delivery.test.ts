import { createHmac } from "node:crypto";
import { signSlackBridgeRequest, SlackWorkspaceEventSchema, type SlackWorkspaceSubscriptionRequest } from "@matrix-os/contracts/slack-bridge";
import { Hono } from "hono";
import { sql, type Kysely } from "kysely";
import { afterEach, expect, it, vi } from "vitest";
import { createBotStateTransactions } from "../../packages/gateway/src/bots/events.js";
import { createSlackWorkspaceRouteResolver } from "../../packages/gateway/src/slack/agent-routes.js";
import { createSlackMentionSummaries } from "../../packages/gateway/src/slack/mention-summary.js";
import { bootstrapChatSharing } from "../../packages/gateway/src/chat/sharing.js";
import { startBots } from "../../packages/gateway/src/startup/bots.js";
import { resolveSlackPlatform } from "../../packages/gateway/src/startup/slack-platform.js";
import { requestFixture } from "./bots/routine-cli-request-support.js";
import { registerOwnerSlack, startOwnerSlack } from "../../packages/gateway/src/startup/slack-owner.js";
import { createSlackOwnerClient } from "../../packages/gateway/src/startup/slack-owner-client.js";
import { createSlackHomeTransport } from "../../packages/platform/src/slack-home-transport.js";
import type { SlackDatabase } from "../../packages/platform/src/slack/database.js";
import { SLACK_BOT_SCOPES, SLACK_SHARED_PREVIEW_BOT_SCOPES } from "../../packages/platform/src/slack/api.js";
import { createSlackApp } from "../../packages/platform/src/slack/wiring.js";
import { startSlackInstallation } from "../../shell/src/lib/slack-install.js";
import { finishSlackOAuth, readSlackOAuthQuery } from "../../shell/src/lib/slack-oauth-completion.js";
import { createRealBotStateDatabase, insertChat } from "./bots/bot-state-support.js";
import { ownerRuleHarness } from "./slack-rule-tools-support.js";
import { summaryRuntime } from "./slack-summary-runtime-support.js";

const workspace = { appId: "A123", teamId: "T123", organizationId: "org_workspace" };
const config = {
  appId: workspace.appId, clientId: "123.456", clientSecret: "c".repeat(32), signingSecret: "s".repeat(32),
  tokenEncryptionKey: Buffer.alloc(32, 42).toString("base64"), publicBaseUrl: "https://platform.example",
};
const owners = [
  {
    ownerId: "user_alpha", runtimeId: "runtime_alpha", slackUserId: "U111", dm: "D111", botId: "bot_alpha1234567890",
    chatId: "chat_alpha", channel: { id: "C111", name: "rabbit-alpha" }, token: "a".repeat(64),
    origin: "https://alpha.example",
  },
  {
    ownerId: "user_beta", runtimeId: "runtime_beta", slackUserId: "U222", dm: "D222", botId: "bot_beta1234567890",
    chatId: "chat_beta", channel: { id: "C222", name: "rabbit-beta" }, token: "b".repeat(64),
    origin: "https://beta.example",
  },
] as const;
type TestOwner = (typeof owners)[number];
const [alpha, beta] = owners;
const session = (owner: TestOwner) => `session-${owner.ownerId}`;
const cleanup: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

it.for(["public", "private", "shared-preview"] as const)("%s channel summary isolation after reauthorization and unlink", { timeout: 60_000 }, async (visibility, { task }) => {
  const restricted = visibility !== "public";
  const shared = visibility === "shared-preview";
  const scopes = shared ? SLACK_SHARED_PREVIEW_BOT_SCOPES : SLACK_BOT_SCOPES;
  const dispatches: Array<{ eventId: string; ownerId: string; channelId: string; marker: string }> = [];
  const platformDatabase = await createRealBotStateDatabase();
  cleanup.push(platformDatabase.destroy);
  const fixed = new Date();
  const now = () => fixed;
  const timestamp = Math.floor(fixed.getTime() / 1000);
  const channels = owners.map(owner => owner.channel);
  const gateways = new Map<string, Hono>();
  const transport = createSlackHomeTransport({
    fetchImpl: async (url, init) => {
      const gateway = gateways.get(new URL(String(url)).origin);
      if (!gateway) throw new Error("Unknown fixture home");
      return gateway.fetch(new Request(url, init));
    },
  });
  // Exercise the production Slack API adapter. Only Slack's HTTP responses are simulated here.
  const challenges: Array<{ dm: string; text: string }> = [];
  const exchanges: string[] = [];
  let botToken = "xoxb-fixture-bot-token";
  const unexpected: string[] = [];
  const slackFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const params = request.method === "GET" ? url.searchParams : new URLSearchParams(await request.text());
    if (url.origin !== "https://slack.com") throw new Error("Unexpected Slack provider");
    if (url.pathname === "/api/oauth.v2.access") {
      exchanges.push(params.get("code") ?? "");
      if (params.get("code") === "fixture-reauthorize") botToken = "xoxb-fixture-renewed-token";
      expect(params.get("redirect_uri")).toBe(config.publicBaseUrl + "/api/slack/oauth/callback");
      return Response.json({
        ok: true, app_id: workspace.appId, team: { id: workspace.teamId }, bot_user_id: "UBOT",
        access_token: botToken, token_type: "bot", scope: scopes.join(","),
        authed_user: { id: alpha.slackUserId },
      });
    }
    expect(request.headers.get("authorization")).toBe(`Bearer ${botToken}`);
    const channel = channels.find(item => item.id === params.get("channel"));
    switch (url.pathname) {
      case "/api/chat.postMessage":
        challenges.push({ dm: params.get("channel")!, text: params.get("text")! });
        return Response.json({ ok: true, ts: `${timestamp}.000001` });
      case "/api/conversations.list":
        return Response.json({ ok: true, channels: shared ? channels.map(item => ({ ...item,
          is_private: true, is_member: true, is_group: true, is_archived: false, is_ext_shared: false })) : channels });
      case "/api/conversations.info":
        if (!channel) throw new Error("Unknown channel");
        return Response.json({ ok: true, channel: {
          ...channel, is_member: true, is_channel: !restricted, is_private: restricted, is_group: restricted,
          is_archived: false, is_ext_shared: false,
        } });
      case "/api/conversations.members": {
        if (!channel) throw new Error("Unknown channel");
        const members = owners.filter(owner => !restricted || owner.channel.id === channel.id);
        return Response.json({ ok: true, members: ["UBOT", ...members.map(owner => owner.slackUserId)] });
      }
      default:
        unexpected.push(url.pathname);
        throw new Error("Unexpected provider call");
    }
  };
  const platform = await createSlackApp({
    sharedPreview: shared ? {
      ownerId: alpha.ownerId, organizationId: workspace.organizationId, teamId: workspace.teamId,
      channelIds: channels.map(c => c.id), slackUserIds: owners.map(o => o.slackUserId),
      actorIdBySlackUserId: Object.fromEntries(owners.map(o => [o.slackUserId, o.ownerId])),
    } : undefined,
    db: platformDatabase.db as unknown as Kysely<SlackDatabase>, config, fetchImpl: slackFetch, now, startCleanup: false,
    resolveActor: async context => owners.find(owner => context.req.header("authorization") === `Bearer ${session(owner)}`)?.ownerId ?? null,
    requireOrgAdmin: async ({ actorId, organizationId }) =>
      actorId === alpha.ownerId && organizationId === workspace.organizationId,
    authorizeChannelBinding: async () => false,
    isCurrentMember: async ({ actorId, organizationId }) =>
      organizationId === workspace.organizationId && owners.some(owner => owner.ownerId === actorId),
    resolveDestination: async () => { throw new Error("Summary must not select the sender's personal destination"); },
    authenticateRuntime: async context => owners.find(owner => context.req.header("authorization") === `Bearer ${owner.token}`) ?? null,
    dispatch: vi.fn(async () => { throw new Error("Summary must not use the interactive Slack dispatch"); }),
    workspaceRuntimeCurrent: async ({ ownerId, runtimeId }) =>
      owners.some(owner => owner.ownerId === ownerId && owner.runtimeId === runtimeId),
    async dispatchWorkspace(event, signal) {
      const owner = owners.find(candidate => candidate.ownerId === event.ownerId && candidate.runtimeId === event.runtimeId);
      if (!owner) throw new Error("Platform routed to an unexpected fixture home");
      dispatches.push({ eventId: event.eventId, ownerId: owner.ownerId, channelId: event.channelId, marker: event.text });
      await transport(owner, "workspace-event", event, signal);
    },
  });
  cleanup.push(platform.close);
  const shellFetch: typeof fetch = async (input, init) =>
    platform.routes.fetch(new Request(new URL(String(input), config.publicBaseUrl), init));
  const admin = async () => session(alpha);
  const employee = async () => session(beta);
  const start = (getToken: typeof admin) =>
    startSlackInstallation(workspace.organizationId, config.publicBaseUrl, getToken, shellFetch);
  expect(await start(employee)).toEqual({ status: "forbidden" });
  const consent = await start(admin);
  if (consent.status !== "ready") throw new Error("Expected administrator consent URL");
  const consentParams = new URL(consent.url).searchParams;
  expect(consentParams.get("scope")?.split(",")).toEqual(scopes);
  const callback = new URL(consentParams.get("redirect_uri")!);
  callback.searchParams.set("code", "fixture-code");
  callback.searchParams.set("state", consentParams.get("state")!);
  const handoff = await platform.routes.request(callback.href, { headers: { accept: "text/html" } });
  expect(handoff.status).toBe(303);
  const completion = new URL(handoff.headers.get("location")!, config.publicBaseUrl);
  expect(completion.origin).toBe(config.publicBaseUrl);
  expect(completion.pathname).toBe("/slack/oauth/complete");
  const query = readSlackOAuthQuery(completion.search);
  if (!query) throw new Error("Invalid Slack callback query");
  expect(await finishSlackOAuth(query, employee, shellFetch)).toBe("forbidden");
  expect(exchanges).toEqual([]);
  expect(await finishSlackOAuth(query, admin, shellFetch)).toBe("connected");
  expect(await finishSlackOAuth(query, admin, shellFetch)).toBe("expired");
  expect(exchanges).toEqual(["fixture-code"]);

  async function deliver(eventId: string, event: Record<string, string>) {
    const body = JSON.stringify({
      type: "event_callback", api_app_id: workspace.appId, team_id: workspace.teamId, event_id: eventId, event,
    });
    const signature = createHmac("sha256", config.signingSecret).update(`v0:${timestamp}:${body}`).digest("hex");
    const response = await platform.routes.request("/webhooks/slack/events", {
      method: "POST", body, headers: { "x-slack-request-timestamp": String(timestamp), "x-slack-signature": `v0=${signature}` },
    });
    expect(response.status).toBe(200);
  }

  async function prepareOwner(owner: TestOwner) {
    const { ownerId, runtimeId, slackUserId, botId, chatId, channel, token, origin } = owner;
    // Even the installer needs to prove their Slack identity in a separate signed DM.
    expect(await platform.repository.getLink(workspace.appId, workspace.teamId, slackUserId)).toBeNull();
    await deliver(`EvConnect${slackUserId}`, {
      type: "message", channel_type: "im", channel: owner.dm, user: slackUserId, ts: `${timestamp}.000001`, text: "connect",
    });
    const message = challenges.at(-1);
    expect(message?.dm).toBe(owner.dm);
    const url = new URL(message!.text.split(" ").at(-1)!);
    expect(url.origin).toBe(config.publicBaseUrl);
    expect(url.pathname).toBe("/slack/link");
    const authorization = `Bearer ${session(owner)}`;
    const page = await platform.routes.request(url.href, { headers: { authorization } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Connect my Matrix");
    const complete = () => platform.routes.request("/api/slack/link/complete", {
      method: "POST", headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ token: url.searchParams.get("token") }),
    });
    expect((await complete()).status).toBe(200);
    expect((await complete()).status).toBe(409);
    expect(await platform.repository.getLink(workspace.appId, workspace.teamId, slackUserId)).toMatchObject({ actorId: ownerId });
    const fixture = await createRealBotStateDatabase();
    cleanup.push(fixture.destroy);
    await insertChat(fixture.db, chatId, ownerId);
    await fixture.db.insertInto("bot_chat_bindings").values({
      owner_id: ownerId, bot_id: botId, chat_id: chatId, kind: "direct", created_at: fixed, removed_at: null,
    }).execute();
    const client = createSlackOwnerClient({
      platformUrl: config.publicBaseUrl, handle: channel.name, token,
      fetchImpl: async (url, init) => platform.routes.fetch(new Request(url, init)),
    });
    const harness = await ownerRuleHarness({
      fixture, now, context: { enrollment: async () => undefined },
      enrollment: { access: { ownerId, runtimeId, botId, chatId, grantId: token }, ...workspace, channel },
      workspaceSource: client.discoverWorkspaceSource, registerWorkspaceSource: client.registerWorkspaceSource,
    });
    const summaries = await createSlackMentionSummaries({
      db: fixture.db, ownerId, runtimeId, now, authorize: client.readThreadContextAccess, readThread: client.readSummaryThread,
      routed: createSlackWorkspaceRouteResolver({
        ownerId, runtimeId, transact: createBotStateTransactions(harness.repository),
        isActiveManagedAgent: async (actorId, agentId) => actorId === ownerId && agentId === botId,
        verifyChannel: client.verifyWorkspaceChannel,
      }),
    });
    const gateway = new Hono();
    gateways.set(origin, gateway);
    cleanup.push(registerOwnerSlack({
      // The real home transport signs at dispatch time. Verify on that same clock,
      // even when setting up both databases takes longer than the allowed skew.
      app: gateway, ownerId, token, summaries, startDrain: false,
      authority: { authorize: async () => { throw new Error("Summary has no collaboration authority"); } },
    }).close);
    const instruction = `Summarize new messages from #${channel.name} in English in this private Chat.`;
    const { draft } = await harness.call(await harness.turn(instruction), {
      operation: "preview_workspace_scope", ownerInstruction: instruction,
      selection: { kind: "selected", channels: [channel.name] },
      definition: { trigger: "new_message", cadence: { kind: "immediate" }, focus: "synthetic update", language: "English" },
    });
    expect(draft).toMatchObject({
      destination: "This private Matrix Chat", workspaceScope: { kind: "selected", channels: [channel] },
    });
    expect(await harness.call(await harness.turn(draft.saveCommand), {
      operation: "confirm", draftId: draft.draftId, ownerInstruction: draft.saveCommand,
    })).toMatchObject({ saved: true });
    await harness.finish();
    const runtime = await summaryRuntime(fixture.db, summaries, ownerId, botId, `Private summary for ${channel.name}.`);
    cleanup.push(runtime.close);
    const results = async () => {
      const page = await harness.repository.getDetailPage(harness.owner, chatId, { limit: 20 });
      return page?.messages.filter(message => message.role === "assistant" && message.state === "committed");
    };
    const jobs = async () => (await sql`SELECT chat_id, owner_id, state FROM slack_mention_summary_jobs
      ORDER BY envelope->>'ts'`.execute(fixture.db)).rows;
    const receipts = async () => (await sql`
      SELECT job.envelope->>'eventId' AS event_id, run.id AS run_id, message.id AS message_id
      FROM slack_mention_summary_jobs job
      JOIN chat_runs run ON run.chat_id = job.chat_id AND run.client_request_id = job.request_id
      JOIN chat_messages message ON message.run_id = run.id AND message.chat_id = run.chat_id
      WHERE run.status = 'completed' AND message.role = 'assistant' AND message.state = 'committed'
      ORDER BY job.envelope->>'ts'
    `.execute(fixture.db)).rows;
    const canRead = (subscription: SlackWorkspaceSubscriptionRequest, channelId = channel.id) =>
      client.verifyWorkspaceChannel({ ...subscription, channelId }, AbortSignal.timeout(5_000));
    return { summaries, runtime, results, jobs, receipts, canRead };
  }

  // Use separate owner databases and bind the same installed Workspace to two private Chats.
  const a = await prepareOwner(alpha);
  const b = await prepareOwner(beta);
  expect(challenges.map(message => message.dm)).toEqual([alpha.dm, beta.dm]);
  const installationCount = async () => (await sql<{ count: number }>`SELECT COUNT(*)::INTEGER AS count FROM slack_installations`
    .execute(platformDatabase.db)).rows[0]!.count;
  expect(await installationCount()).toBe(1);
  const installed = await platform.repository.getInstallation(workspace.appId, workspace.teamId);
  expect(installed).toMatchObject({ generation: 1, state: "active" });
  const subscriptions = await platform.repository.listWorkspaceSubscriptions(installed!);
  expect(subscriptions.map(row => row.source.ownerId)).toEqual([alpha.ownerId, beta.ownerId]);
  const [aGrant, bGrant] = subscriptions;
  expect(await a.canRead(aGrant!)).toBe(true);
  expect(await b.canRead(bGrant!)).toBe(true);
  expect(await a.canRead(bGrant!)).toBe(false);
  expect(await b.canRead(aGrant!)).toBe(false);

  const crossChannelAccess = {
    alphaReadsBeta: await a.canRead(aGrant!, beta.channel.id),
    betaReadsAlpha: await b.canRead(bGrant!, alpha.channel.id),
  };
  if (restricted) expect(crossChannelAccess).toEqual({ alphaReadsBeta: false, betaReadsAlpha: false });

  // Repeat Add to Slack after both owners saved their rules. Do not rediscover or resubscribe.
  const repeat = await start(admin);
  if (repeat.status !== "ready") throw new Error("Expected administrator consent URL");
  const state = new URL(repeat.url).searchParams.get("state")!;
  const renewal = { state, code: "fixture-reauthorize" };
  expect(await finishSlackOAuth(renewal, admin, shellFetch)).toBe("connected");
  expect(await finishSlackOAuth(renewal, admin, shellFetch)).toBe("expired");
  const renewed = await platform.repository.getInstallation(workspace.appId, workspace.teamId);
  expect(renewed).toMatchObject({ generation: installed!.generation, state: "active", botUserId: installed!.botUserId });
  const afterRenewal = await platform.repository.listWorkspaceSubscriptions(renewed!);
  expect(afterRenewal).toEqual(subscriptions);
  expect(renewed!.encryptedBotToken).not.toBe(installed!.encryptedBotToken);
  expect(await a.canRead(aGrant!)).toBe(true);
  expect(await b.canRead(bGrant!)).toBe(true);

  const inputs: Array<{ eventId: string; sender: string; channelId: string; marker: string }> = [];
  function send(offset: number, recipient: TestOwner, sender: TestOwner, marker: string) {
    const eventId = `EvRabbit${offset}`;
    inputs.push({ eventId, sender: sender.slackUserId, channelId: recipient.channel.id, marker });
    return deliver(eventId, {
      type: "message", channel_type: restricted ? "group" : "channel", channel: recipient.channel.id,
      user: sender.slackUserId, ts: `${timestamp + offset}.000001`, text: marker,
    });
  }
  const source = (owner: TestOwner, offset: number) => ({ parts: [
    { type: "text", text: `Private summary for ${owner.channel.name}.` },
    { type: "text", text: `\n\n[View Slack message](https://app.slack.com/client/${workspace.teamId}/${owner.channel.id}/${timestamp + offset}.000001)` },
  ] });
  const completed = (owner: TestOwner) => ({ chat_id: owner.chatId, owner_id: owner.ownerId, state: "completed" });
  const receipt = (offset: number) => ({
    event_id: `EvRabbit${offset}`, run_id: expect.stringMatching(/^run_/), message_id: expect.stringMatching(/^msg_/),
  });

  // Public senders are the opposite subscriber. In private channels each sender is the only human member.
  const senderA = restricted ? alpha : beta;
  const senderB = restricted ? beta : alpha;
  await send(1, alpha, senderA, "RABBIT_ALPHA_BEFORE");
  await send(2, beta, senderB, "RABBIT_BETA_BEFORE");
  await send(1, alpha, senderA, "RABBIT_ALPHA_BEFORE");
  await Promise.all([a.summaries.drain(), b.summaries.drain()]);
  await expect.poll(a.results, { timeout: 15_000 }).toMatchObject([source(alpha, 1)]);
  await expect.poll(b.results, { timeout: 15_000 }).toMatchObject([source(beta, 2)]);
  await Promise.all([a.summaries.drain(), b.summaries.drain()]);
  expect(await a.receipts()).toEqual([receipt(1)]);
  expect(await b.receipts()).toEqual([receipt(2)]);
  expect(await a.jobs()).toEqual([completed(alpha)]);
  expect(await b.jobs()).toEqual([completed(beta)]);
  expect(a.runtime.modelRequests).toHaveLength(1);
  expect(b.runtime.modelRequests).toHaveLength(1);

  const revoke = await platform.routes.request(`/api/slack/workspaces/${workspace.teamId}/link`, {
    method: "DELETE", headers: { authorization: `Bearer ${session(alpha)}` },
  });
  expect(revoke.status).toBe(204);
  expect(await platform.repository.getLink(workspace.appId, workspace.teamId, alpha.slackUserId)).toBeNull();
  expect(await platform.repository.getLink(workspace.appId, workspace.teamId, beta.slackUserId)).toMatchObject({ actorId: beta.ownerId });
  expect(await platform.repository.getInstallation(workspace.appId, workspace.teamId)).toEqual(renewed);
  expect(await installationCount()).toBe(1);

  const survivors = await platform.repository.listWorkspaceSubscriptions(renewed!);
  expect(survivors).toEqual([bGrant]);
  const accessAfterUnlink = { alpha: await a.canRead(aGrant!), beta: await b.canRead(bGrant!) };
  expect(accessAfterUnlink).toEqual({ alpha: false, beta: true });
  await send(3, alpha, senderA, "RABBIT_ALPHA_REVOKED");
  await send(4, beta, senderB, "RABBIT_BETA_SURVIVOR");
  await Promise.all([a.summaries.drain(), b.summaries.drain()]);
  await expect.poll(b.results, { timeout: 15_000 }).toMatchObject([source(beta, 2), source(beta, 4)]);
  await Promise.all([a.summaries.drain(), b.summaries.drain()]);
  expect(await a.receipts()).toEqual([receipt(1)]);
  expect(await b.receipts()).toEqual([receipt(2), receipt(4)]);
  expect(await a.results()).toMatchObject([source(alpha, 1)]);
  expect(await a.jobs()).toEqual([completed(alpha)]);
  expect(await b.jobs()).toEqual([completed(beta), completed(beta)]);
  expect(a.runtime.modelRequests).toHaveLength(1);
  expect(b.runtime.modelRequests).toHaveLength(2);
  expect(JSON.stringify(a.runtime.modelRequests)).toContain("RABBIT_ALPHA_BEFORE");
  expect(JSON.stringify(a.runtime.modelRequests)).not.toContain("RABBIT_BETA_");
  expect(JSON.stringify(b.runtime.modelRequests[0])).toContain("RABBIT_BETA_BEFORE");
  expect(JSON.stringify(b.runtime.modelRequests[1])).toContain("RABBIT_BETA_SURVIVOR");
  expect(JSON.stringify(b.runtime.modelRequests)).not.toContain("RABBIT_ALPHA_");
  if (restricted) {
    // Inspect the transport boundary before the Gateway could discard a forbidden event.
    expect(dispatches).toEqual([
      { eventId: "EvRabbit1", ownerId: alpha.ownerId, channelId: alpha.channel.id, marker: "RABBIT_ALPHA_BEFORE" },
      { eventId: "EvRabbit2", ownerId: beta.ownerId, channelId: beta.channel.id, marker: "RABBIT_BETA_BEFORE" },
      { eventId: "EvRabbit4", ownerId: beta.ownerId, channelId: beta.channel.id, marker: "RABBIT_BETA_SURVIVOR" },
    ]);
  }
  // The two connect DMs were the only Slack writes. Neither summary nor unlink permits a reply or reaction.
  expect(challenges.map(message => message.dm)).toEqual([alpha.dm, beta.dm]);
  expect(exchanges).toEqual(["fixture-code", "fixture-reauthorize"]);
  expect(unexpected).toEqual([]);

  // Machine-readable synthetic receipts for the JSON reporter. Never include OAuth or DM challenge material.
  Object.assign(task.meta, { fixture: {
    visibility, crossChannelAccess, dispatches,
    installationCount: await installationCount(), exchanges: exchanges.length, connectDMs: challenges.length,
    subscriptionsBefore: subscriptions.length, subscriptionsAfterRenewal: afterRenewal.length,
    subscriptionsAfter: survivors.length, accessAfterUnlink, inputs,
    alpha: { chatId: alpha.chatId, receipts: await a.receipts() },
    beta: { chatId: beta.chatId, receipts: await b.receipts() },
  } });
});

const callback = "https://pr-3613---matrix-platform-preview-fixture-ey.a.run.app";
const previews = owners.map(({ ownerId, slackUserId, token, channel }, index) => {
  const handle = index ? "pv-2275-87654321" : "pv-2275-12345678";
  const machineId = index ? "bbbbbbbb-1111-4111-8111-123456789abc" : "aaaaaaaa-1111-4111-8111-123456789abc";
  const privateTarget = { ownerId, handle, machineId, platformOrigin: callback };
  const env = {
    MATRIX_USER_ID: ownerId, MATRIX_HANDLE: handle, MATRIX_RUNTIME_SLOT: handle, MATRIX_MACHINE_ID: machineId,
    MATRIX_PREVIEW_RUNTIME: "true", MATRIX_COLLABORATION_DISABLED: "1",
    PLATFORM_INTERNAL_URL: "https://control.example", UPGRADE_TOKEN: "c".repeat(64),
    MATRIX_SLACK_PRIVATE_PREVIEW_TARGET: JSON.stringify(privateTarget),
    MATRIX_SLACK_PLATFORM_URL: callback, MATRIX_SLACK_PLATFORM_TOKEN: token,
  };
  return { env, ownerId, slackUserId, channel, connection: { privateTarget, handle, machineId, runtimeSlot: handle, token, platformUrl: callback } };
});

it("binds each private Gateway to its own identity on the shared callback without changing the core transport", () => {
  for (const { env, connection } of previews) {
    const original = { ...env };
    const selected = resolveSlackPlatform(env);
    expect(selected.botConnection).toEqual(connection);
    expect(selected.connection).toMatchObject({ platformUrl: callback, token: connection.token, handle: connection.handle });
    expect(env).toEqual(original);
  }
});

it("fails closed on partial, crossed, core, non-private and mixed private Gateway configuration", () => {
  const { env, connection: { privateTarget, token } } = previews[0];
  const target = (patch: object) => ({ MATRIX_SLACK_PRIVATE_PREVIEW_TARGET: JSON.stringify({ ...privateTarget, ...patch }) });
  for (const patch of [
    { MATRIX_SLACK_PRIVATE_PREVIEW_TARGET: undefined }, { MATRIX_SLACK_PRIVATE_PREVIEW_TARGET: "{" },
    { MATRIX_SLACK_PLATFORM_TOKEN: undefined, MATRIX_SLACK_PLATFORM_URL: undefined }, { MATRIX_SLACK_PLATFORM_TOKEN: "bad" },
    { MATRIX_SLACK_PLATFORM_TOKEN: env.UPGRADE_TOKEN }, { MATRIX_AUTH_TOKEN: token }, { MATRIX_PREVIEW_PLATFORM_AUTH_TOKEN: token },
    { MATRIX_SLACK_PLATFORM_URL: callback + "/path" }, { MATRIX_SLACK_PLATFORM_URL: callback.replace("3613", "2275") },
    { ...target({ platformOrigin: "https://control.example" }), MATRIX_SLACK_PLATFORM_URL: "https://control.example" },
    { MATRIX_SLACK_DEV_TARGET: "{}" }, { MATRIX_PREVIEW_RUNTIME: "false" }, { MATRIX_COLLABORATION_DISABLED: undefined },
    { MATRIX_USER_ID: beta.ownerId }, { MATRIX_CLERK_USER_ID: beta.ownerId }, { MATRIX_RUNTIME_SLOT: "dev" },
    { MATRIX_MACHINE_ID: previews[1].connection.machineId }, { MATRIX_HANDLE: previews[1].connection.handle },
    target({ ownerId: beta.ownerId }), target({ role: "admin" }),
    { ...target({ handle: "pr-3613" }), MATRIX_HANDLE: "pr-3613", MATRIX_RUNTIME_SLOT: "pr-3613" },
  ]) expect(resolveSlackPlatform({ ...env, ...patch }), JSON.stringify(patch)).toEqual({ connection: undefined, botConnection: null });
});

it.each(["matched", "crossed", "unpinned"])("private Gateway startup with a %s machine binding", async mode => {
  const data = await createRealBotStateDatabase();
  cleanup.push(data.destroy);
  const fixture = await requestFixture(data.db, { recipeRef: { recipeId: "personal-assistant", version: "2026-09-30.1" } });
  cleanup.push(fixture.close);
  await bootstrapChatSharing(fixture.chats.kysely);
  const { connection, env, ownerId, slackUserId, channel } = previews[0];
  const platform = { ...connection, privateTarget: mode === "unpinned" ? undefined : connection.privateTarget };
  const services = await startBots({
    homePath: fixture.home, repository: fixture.chats, agents: fixture.agents, runtimeOwnerId: ownerId,
    computerId: mode === "crossed" ? previews[1].connection.handle : connection.handle, configuredOwnerIds: [ownerId],
    executionRoots: { resolve: vi.fn() }, providers: { getSnapshot: vi.fn() },
    host: { available: true, client: {}, registerAuthorizer: vi.fn(() => vi.fn()) } as never, slackPlatform: platform,
    routineActionPlatform: { handle: connection.handle, machineId: connection.machineId, runtimeSlot: connection.runtimeSlot,
      platformUrl: env.PLATFORM_INTERNAL_URL, token: env.UPGRADE_TOKEN },
  });
  if (!services) throw new Error("Bot startup failed");
  cleanup.push(services.close);
  const app = new Hono();
  const runtime = await startOwnerSlack({ app, ownerId, ...platform, bots: services, collaboration: null,
    repository: null, orchestrator: null, executionRoots: null });
  cleanup.push(runtime.close);
  const path = "/api/internal/slack/workspace-event";
  const stamp = new Date().toISOString(), ts = Math.floor(Date.now() / 1000) + ".000001";
  const identity = { ownerId, runtimeId: connection.machineId, appId: workspace.appId, teamId: workspace.teamId, installationGeneration: 1 };
  const event = SlackWorkspaceEventSchema.parse({ ...identity,
    workspace: { ...identity, organizationId: workspace.organizationId, slackUserId, linkCreatedAt: stamp },
    workspaceOwnerMention: false, workspaceCheckedAt: stamp, sourceId: "d".repeat(64), channelId: channel.id,
    eventId: "EvProbe", userId: slackUserId, text: "Local fixture only", ts, threadTs: ts });
  const send = async (token: string, body = JSON.stringify(event)) => (await app.request(path, {
    method: "POST", body, headers: await signSlackBridgeRequest({ token, path, body }),
  })).status;
  expect(await send(env.UPGRADE_TOKEN)).toBe(401);
  expect(await send(beta.token)).toBe(401);
  expect(await send(connection.token)).toBe(mode === "matched" ? 202 : 404);
  expect(Boolean(services.slackThreadContext)).toBe(mode === "matched");
  if (mode === "matched") expect(await send(connection.token, JSON.stringify({ ...event, ownerId: beta.ownerId,
    workspace: { ...event.workspace, ownerId: beta.ownerId } }))).toBe(403);
  // A signed event alone cannot create a chat without a saved private rule.
  expect(await data.db.selectFrom("chat_runs").select("id").execute()).toHaveLength(0);
}, 30_000);
