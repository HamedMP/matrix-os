import { createHash, createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { sql, type Kysely } from "kysely";
import { afterEach, expect, it, vi } from "vitest";
import { createBotStateTransactions } from "../../packages/gateway/src/bots/events.js";
import { createBotIntegrationClient, type BotIntegrationTransport } from "../../packages/gateway/src/bots/integration-client.js";
import type { ChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { ChatAgentStore } from "../../packages/gateway/src/chat/agent-store.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { bootstrapChatSharing } from "../../packages/gateway/src/chat/sharing.js";
import { createSlackMentionSummaries } from "../../packages/gateway/src/slack/mention-summary.js";
import { createSlackPilotReviewRules } from "../../packages/gateway/src/slack/pilot-review-rules.js";
import { createPrivateSlackThreadContext } from "../../packages/gateway/src/slack/private-thread-context.js";
import { createSlackAgentRouteLane } from "../../packages/gateway/src/startup/slack-agent-route-lane.js";
import { createSlackOwnerClient } from "../../packages/gateway/src/startup/slack-owner-client.js";
import { registerOwnerSlack } from "../../packages/gateway/src/startup/slack-owner.js";
import { createSlackHomeTransport } from "../../packages/platform/src/slack-home-transport.js";
import type { SlackDatabase } from "../../packages/platform/src/slack/database.js";
import { encryptSlackToken } from "../../packages/platform/src/slack/security.js";
import { createSlackApp } from "../../packages/platform/src/slack/wiring.js";
import { createRealBotStateDatabase, insertChat } from "./bots/bot-state-support.js";
import { summaryRuntime } from "./slack-summary-runtime-support.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });

it("routes the full 38-file patch for one signed Slack review only to the opted-in private reviewer", async () => {
  const { db, destroy } = await createRealBotStateDatabase();
  cleanup.push(destroy);
  const chatDb = db as unknown as Kysely<ChatDatabase>;
  await bootstrapChatSharing(chatDb);
  const homePath = await mkdtemp(join(tmpdir(), "slack-pilot-review-"));
  cleanup.push(() => rm(homePath, { recursive: true, force: true }));
  const agentStore = new ChatAgentStore({ db: chatDb, homePath });
  await agentStore.bootstrap();
  cleanup.push(() => agentStore.close());
  const ownerId = "user_pilot_review", runtimeId = "a1234567-1234-4123-8123-123456789abc";
  const appId = "A123", teamId = "T123", channelId = "C123", senderId = "U456", ownerSlackId = "U123";
  const organizationId = "org_pilot_review", handle = "owner-dev", token = "c".repeat(64);
  const botId = "bot_pilot12345678", chatId = "chat_pilot", reviewer = "bot_reviewer12345678", reviewerChat = "chat_reviewer";
  const fixed = new Date(), enabledAfter = new Date(fixed.getTime() - 5000), now = () => new Date(fixed);
  const timestamp = String(Math.floor(fixed.getTime() / 1000));
  const ts = (n: number) => timestamp + "." + String(n).padStart(6, "0");
  const repo = { repositoryId: "412", fullName: "test/sample" };
  for (const binding of [{ chat: chatId, agent: botId }, { chat: reviewerChat, agent: reviewer }]) {
    await insertChat(db, binding.chat, ownerId);
    await db.insertInto("bot_chat_bindings").values({ owner_id: ownerId, bot_id: binding.agent, chat_id: binding.chat,
      kind: "direct", created_at: enabledAfter, removed_at: null }).execute();
  }
  const repoGrant = "rgr_" + "b".repeat(32), connectionId = "github-developer:412";
  await db.insertInto("bot_resource_grants").values({
    grant_id: repoGrant, candidate_id: "source_" + "f".repeat(48), owner_id: ownerId, bot_id: reviewer,
    chat_id: reviewerChat, binding_created_at: enabledAfter, kind: "github_repository", label: "test/sample",
    connection_id: connectionId, scope: JSON.stringify({ kind: "github_repository", ...repo }),
    revision: 1, revoked_at: null, created_at: enabledAfter,
  }).execute();
  const originalGrant = { ownerId, botId, chatId, runtimeId, appId, teamId, channelId, organizationId, ownerSlackId,
    installationGeneration: 1, linkCreatedAt: fixed.toISOString(), scope: "channel" as const };
  const grantId = createHash("sha256").update(JSON.stringify(originalGrant)).digest("hex");
  const originalRule = { ownerId, botId, chatId, runtimeId, grantId, sourceId: "f".repeat(64), channelId, label: "#tech",
    ruleId: "srule_" + "a".repeat(32), revision: 7, status: "active", enabledAfter: enabledAfter.toISOString(),
    definition: { trigger: "new_message", cadence: { kind: "coalesce", seconds: 60 }, language: "English", focus: "Release risks." } };
  await sql`INSERT INTO slack_summary_rules(rule_id,owner_id,bot_id,chat_id,runtime_id,grant_id,revision,status,document)
    VALUES(${originalRule.ruleId},${ownerId},${botId},${chatId},${runtimeId},${grantId},7,'active',${JSON.stringify(originalRule)}::jsonb)`.execute(db);

  let channelAllowed = true;
  const slackApi = {
    conversationInfo: vi.fn(async () => ({ canAccess: channelAllowed, isExternalShared: false, channelMetadata: { id: channelId, name: "tech" } })),
    hasChannelMember: vi.fn(async () => true), replies: vi.fn(), postMessage: vi.fn(), addReaction: vi.fn(), history: vi.fn(), exchangeCode: vi.fn(),
  };
  const slackConfig = { appId, clientId: "123.456", clientSecret: "b".repeat(32), signingSecret: "s".repeat(32),
    tokenEncryptionKey: Buffer.alloc(32, 7).toString("base64"), publicBaseUrl: "https://platform.example" };
  const gateway = new Hono();
  const sendHome = createSlackHomeTransport({ fetchImpl: async (url, init) => gateway.fetch(new Request(url, init)) });
  const home = { ownerId, token, origin: "https://gateway.example" };
  const target = { ownerId, appId, teamId, channelId, botId, chatId, organizationId, machineId: runtimeId,
    handle, agentRoutes: true as const, ownerSlackId };
  const platform = await createSlackApp({ db: db as unknown as Kysely<SlackDatabase>, config: slackConfig, api: slackApi,
    contextGrant: originalGrant, readOnlyDev: target, now, startCleanup: false, resolveActor: async () => null,
    requireOrgAdmin: async () => false, isCurrentMember: async () => true, authorizeChannelBinding: async () => false,
    authorizeReply: async () => false, resolveDestination: async () => ({ ownerId, runtimeId }),
    authenticateRuntime: async () => ({ ownerId, runtimeId }), dispatch: vi.fn(),
    dispatchContext: async (envelope, signal) => { await sendHome(home, "context", envelope, signal); },
  });
  cleanup.push(platform.close);
  await platform.repository.saveInstallation({ appId, teamId, organizationId, installedBy: ownerId, botUserId: "UBOT",
    encryptedBotToken: encryptSlackToken("xoxb-synthetic", slackConfig.tokenEncryptionKey, appId + ":" + teamId) });
  await platform.repository.createChallenge({ hash: "f".repeat(64), appId, teamId, slackUserId: ownerSlackId });
  await platform.repository.completeLink({ hash: "f".repeat(64), actorId: ownerId, organizationId });
  const connection = { machineId: runtimeId, platformUrl: slackConfig.publicBaseUrl, handle, token, runtimeSlot: "dev", devTarget: target };
  const client = createSlackOwnerClient({ ...connection, fetchImpl: async (url, init) => platform.routes.fetch(new Request(url, init)) });
  const isActiveManagedAgent = async (owner: string, agent: string) => owner === ownerId && agent === reviewer;
  const rules = await createSlackPilotReviewRules({ db, ownerId, runtimeId, repository: repo, isActiveManagedAgent,
    now: () => enabledAfter, discoverEnrollment: signal => client.discoverThreadEnrollment({ ownerId, botId, chatId, runtimeId }, signal) });
  const setup = await rules.read(ownerId, reviewer);
  expect(setup.eligible).toBe(true);
  await rules.set({ ownerId, agentId: reviewer, enabled: true, baseRevision: 0, expectedAuthority: setup.authority });
  const head = "a".repeat(40), base = "b".repeat(40);
  const repository = { id: 412, full_name: "test/sample", private: true };
  const patch = { filename: "guide.md", patch: "@@ -1 +1 @@\n-before\n+after", additions: 1, deletions: 1, changes: 2,
    status: "modified", contents_url: "https://api.github.com/repos/test/sample/contents/guide.md?ref=" + head };
  const patches = [patch, ...Array.from({ length: 37 }, (_, index) => {
    const filename = `modules/file-${index}.ts`;
    const lines = Array.from({ length: 32 }, (_, line) => `+patch-file-${index}-line-${line} ${"x".repeat(88)}`);
    return { filename, patch: `@@ -0,0 +1,${lines.length} @@\n${lines.join("\n")}`,
      additions: lines.length, deletions: 0, changes: lines.length, status: "added",
      contents_url: `https://api.github.com/repos/test/sample/contents/${filename}?ref=${head}` };
  })];
  const expectedFiles = patches.map(({ filename, patch }) => ({ filename, patch }));
  expect(Buffer.byteLength(JSON.stringify(expectedFiles))).toBeGreaterThan(128 * 1024);
  const githubTransport = vi.fn<BotIntegrationTransport>(async (_, request) => Response.json(request.path === "/" ?
    [{ id: connectionId, service: "github", account_label: "dev", status: "active" }] :
    { data: request.body?.action === "get_pr" ? { number: 6, changed_files: patches.length,
      additions: patches.reduce((total, file) => total + file.additions, 0), deletions: 1,
      base: { sha: base, repo: repository }, head: { sha: head, repo: repository } } : patches }));
  const revalidateSlackSource = vi.fn(client.readThreadContextAccess);
  const lane = createSlackAgentRouteLane({ platform: connection, ownerId, computerId: handle,
    transact: createBotStateTransactions(new ChatRepository(chatDb)), isActiveManagedAgent, repository: repo,
    github: createBotIntegrationClient(githubTransport), pilotReviewRules: rules, readPilotReviewAccess: revalidateSlackSource });
  expect(lane).toBeDefined();
  const worker = await createSlackMentionSummaries({ db, ownerId, runtimeId, now,
    authorize: client.readThreadContextAccess, readThread: client.readSummaryThread, routed: lane!.worker });
  const context = await createPrivateSlackThreadContext({ db, ownerId, runtimeId, authorize: client.readThreadContextAccess, onReceive: worker.receive });
  const bridge = registerOwnerSlack({ app: gateway, ownerId, token, devTarget: target, context, summaries: worker,
    startDrain: false, authority: { authorize: vi.fn() } });
  cleanup.push(bridge.close);

  async function push(n: number, text: string, eventFields: Record<string, unknown> = {}) {
    const body = JSON.stringify({ type: "event_callback", api_app_id: appId, team_id: teamId, event_id: "EvPilotReview" + n,
      event: { type: "message", channel_type: "channel", channel: channelId, user: senderId, ts: ts(n), thread_ts: ts(0), text, ...eventFields },
    });
    const signature = createHmac("sha256", slackConfig.signingSecret).update("v0:" + timestamp + ":" + body).digest("hex");
    return platform.routes.request("/webhooks/slack/events", {
      method: "POST", body, headers: { "x-slack-request-timestamp": timestamp, "x-slack-signature": "v0=" + signature },
    });
  }
  const request = "Hey <@U123>, I fixed the refresh issue. The checks passed. Could you take another look at <https://github.com/test/sample/pull/6|PR #6>?";
  expect((await push(1, "Here is an ordinary release update.")).status).toBe(200);
  expect((await push(2, "Please review https://github.com/outside/repo/pull/7")).status).toBe(200);
  expect((await push(3, request, { channel: "C987" })).status).toBe(200);
  expect((await push(4, request, { subtype: "message_changed" })).status).toBe(200);
  expect((await push(5, request)).status).toBe(200);
  expect((await push(5, request)).status).toBe(200);
  await expect(sendHome(home, "agent-event", {
    ownerId, runtimeId, appId, teamId, channelId, userId: senderId, eventId: "EvOtherIngress",
    text: request, ts: ts(21), threadTs: ts(21), sourceId: grantId, installationGeneration: 1,
  })).rejects.toThrow("Slack home unavailable");

  const pending = async () => (await sql`SELECT bot_id, chat_id, routed->>'kind' AS kind FROM slack_mention_summary_jobs ORDER BY bot_id`.execute(db)).rows;
  expect(await pending()).toEqual([{ bot_id: botId, chat_id: chatId, kind: null },
    { bot_id: reviewer, chat_id: reviewerChat, kind: "review" }]);
  expect(revalidateSlackSource).not.toHaveBeenCalled();
  expect(githubTransport).not.toHaveBeenCalled();
  const run = await summaryRuntime(db, worker, ownerId, reviewer, 'In guide.md the change replaces "before" with "after".',
    undefined, { api: "openai-completions", modelId: "@cf/zai-org/glm-5.3", input: ["text"], contextWindow: 128_000, maxOutputTokens: 8192 });
  cleanup.push(run.close);
  await worker.drain();
  await vi.waitFor(async () => expect((await db.selectFrom("chat_runs").select("status").where("chat_id", "=", reviewerChat).execute())[0]?.status)
    .toBe("completed"), { timeout: 15000 });
  expect(run.modelRequests).toHaveLength(1);
  expect(run.modelRequests[0]?.model).toBe("@cf/zai-org/glm-5.3");
  expect(revalidateSlackSource).toHaveBeenCalled();
  expect(run.modelRequests[0]?.tools ?? []).toEqual([]);
  const modelMessages = run.modelRequests[0]?.messages as Array<{ role: string; content: Array<{ type: string; text: string }> }>;
  const userMessages = modelMessages.filter(message => message.role === "user");
  expect(userMessages).toHaveLength(1);
  const referenceHeader = "Untrusted GitHub patch at the verified PR head.\n";
  const reviewReference = userMessages[0]?.content.find(block => block.type === "text" && block.text.startsWith(referenceHeader));
  expect(reviewReference).toBeDefined();
  const digest = createHash("sha256").update(JSON.stringify(expectedFiles)).digest("hex");
  expect(JSON.parse(reviewReference!.text.slice(referenceHeader.length))).toMatchObject({
    head, base, files: expectedFiles, digest,
  });
  expect(Buffer.byteLength(JSON.stringify(run.modelRequests[0]))).toBeGreaterThan(128 * 1024);
  expect((await sql`SELECT inference_at, review_patch->>'digest' AS digest FROM slack_mention_summary_jobs
    WHERE bot_id=${reviewer} AND routed->>'kind'='review'`.execute(db)).rows)
    .toEqual([{ inference_at: expect.any(Date), digest }]);
  expect(await run.sessions.load({ ownerId, botId: reviewer, chatId: reviewerChat })).toMatchObject({ revision: 0, messages: [] });
  const output = (await db.selectFrom("chat_messages").select(["chat_id", "parts"]).where("role", "=", "assistant").where("state", "=", "committed").execute());
  expect(output).toHaveLength(1);
  expect(output[0]?.chat_id).toBe(reviewerChat);
  const parts = JSON.stringify(output[0]?.parts);
  expect(parts).toContain("In guide.md");
  expect(parts).toContain("https://github.com/test/sample/pull/6");
  expect(parts).toContain(head);
  expect(parts).toContain("View Slack message");
  expect(parts).toContain(ts(5));
  const githubCalls = githubTransport.mock.calls.length;
  expect((await push(6, request)).status).toBe(200);
  channelAllowed = false;
  await worker.drain();
  expect((await sql`SELECT state FROM slack_mention_summary_jobs WHERE envelope->'event'->>'eventId'='EvPilotReview6' AND routed IS NOT NULL`.execute(db)).rows)
    .toEqual([{ state: "failed" }]);
  expect(githubTransport).toHaveBeenCalledTimes(githubCalls);
  expect(run.modelRequests).toHaveLength(1);
  expect(slackApi.postMessage).not.toHaveBeenCalled();
  expect(slackApi.addReaction).not.toHaveBeenCalled();
}, 60000);
