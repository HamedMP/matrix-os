import { createHash, createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { sql, type Kysely } from "kysely";
import { afterEach, expect, it, vi } from "vitest";
import { CanonicalChatMessageSchema, MATRIX_PI_BEDROCK_CONTEXT_WINDOW, MATRIX_PI_BEDROCK_GPT_OSS_120B_ID } from "@matrix-os/contracts";
import * as broker from "../../packages/gateway/src/bots/broker-actions.js";
import * as botTasks from "../../packages/gateway/src/bots/task-orchestrator.js";
import { startBots } from "../../packages/gateway/src/startup/bots.js";
import { createBotStateTransactions } from "../../packages/gateway/src/bots/events.js";
import { createBotIntegrationClient, type BotIntegrationTransport } from "../../packages/gateway/src/bots/integration-client.js";
import type { ChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { ChatAgentStore } from "../../packages/gateway/src/chat/agent-store.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { bootstrapChatSharing } from "../../packages/gateway/src/chat/sharing.js";
import { createSlackMentionSummaries } from "../../packages/gateway/src/slack/mention-summary.js";
import { lockSlackReviewPublication } from "../../packages/gateway/src/slack/summary-source-footer.js";
import { fenceSlackPilotReviewPolicyChange } from "../../packages/gateway/src/slack/pilot-review-policy-authority.js";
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

it("wires the worker's numbered review batch and result through production Bot startup", async () => {
  const fixture = await createRealBotStateDatabase();
  cleanup.push(fixture.destroy);
  const homePath = await mkdtemp(join(tmpdir(), "eng85-review-startup-"));
  cleanup.push(() => rm(homePath, { recursive: true, force: true }));
  const repository = new ChatRepository(fixture.db as unknown as Kysely<ChatDatabase>);
  const agents = new ChatAgentStore({ db: repository.kysely, homePath });
  await agents.bootstrap();
  cleanup.push(() => agents.close());
  const createTasks = botTasks.createBotTaskOrchestrator;
  const loadRunSpec = vi.fn<broker.BotRunSource["loadRunSpec"]>();
  const saveReviewResult = vi.fn<NonNullable<broker.BotRunSource["saveReviewResult"]>>().mockResolvedValue(true);
  const tasks = vi.spyOn(botTasks, "createBotTaskOrchestrator").mockImplementation(input => {
      const implementation = createTasks(input);
      return { ...implementation, runSource: { ...implementation.runSource, loadRunSpec, saveReviewResult } };
  });
  const registered = vi.spyOn(broker, "createBotBrokerActions");
  try {
      const services = await startBots({ homePath, repository, agents, executionRoots: { resolve: vi.fn() },
          providers: { getSnapshot: vi.fn() }, host: { available: true, client: {},
              registerAuthorizer: vi.fn(() => vi.fn()) } as never });
      if (!services) throw new Error("Actual Bot startup required");
      cleanup.push(services.close);
      expect(registered).toHaveBeenCalledOnce();
      const runs = registered.mock.calls[0]![0].runs;
      const binding = { readonlySummary: true, readonlyReviewBatched: true } as Parameters<broker.BotRunSource["loadRunSpec"]>[0];
      const result = { index: 1, text: "Second batch reviewed" };
      await runs.loadRunSpec(binding, 1);
      expect.soft(loadRunSpec).toHaveBeenCalledExactlyOnceWith(binding, 1);
      expect.soft(await runs.saveReviewResult?.(binding, result)).toBe(true);
      expect(saveReviewResult).toHaveBeenCalledExactlyOnceWith(binding, result);
  } finally {
      registered.mockRestore();
      tasks.mockRestore();
  }
});
it.each([
  { fileCount: 2, rejectSecondBatch: false, revokeAtPublication: false },
  { fileCount: 5, rejectSecondBatch: false, revokeAtPublication: false },
  { fileCount: 5, rejectSecondBatch: false, revokeAtPublication: false, truncated: true },
  { fileCount: 81, rejectSecondBatch: false, revokeAtPublication: false },
  { fileCount: 81, rejectSecondBatch: true, revokeAtPublication: false },
  { fileCount: 81, rejectSecondBatch: false, revokeAtPublication: true },
  { fileCount: 38, rejectSecondBatch: false, revokeAtPublication: false, contextual: true },
  { fileCount: 38, rejectSecondBatch: false, revokeAtPublication: false, contextual: true, truncated: true },
])("routes a signed Slack review for $fileCount files without partial output (reject batch: $rejectSecondBatch, revoke: $revokeAtPublication, contextual: $contextual, truncated: $truncated)", async ({ fileCount, rejectSecondBatch, revokeAtPublication, contextual, truncated }) => {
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
  let reviewPolicy: string | null | undefined = contextual ? "Review requests from this thread, including follow-ups." : undefined;
  const rootText = "Please review https://github.com/test/sample/pull/6";
  const followUp = "Could you look at this again?";
  const slackApi = {
    conversationInfo: vi.fn(async () => ({ canAccess: channelAllowed, isExternalShared: false, channelMetadata: { id: channelId, name: "tech" } })),
    hasChannelMember: vi.fn(async () => true), replies: vi.fn(async () => ({
      messages: [{ ts: ts(0), user: senderId, text: rootText }, { ts: ts(5), thread_ts: ts(0), user: senderId, text: followUp }],
      hasMore: false,
    })), postMessage: vi.fn(), addReaction: vi.fn(), history: vi.fn(), exchangeCode: vi.fn(),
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
    now: () => enabledAfter, readReviewPolicy: async () => reviewPolicy, discoverEnrollment: signal => client.discoverThreadEnrollment({ ownerId, botId, chatId, runtimeId }, signal) });
  const setup = await rules.read(ownerId, reviewer);
  expect(setup.eligible).toBe(true);
  const enabledReview = await rules.set({ ownerId, agentId: reviewer, enabled: true, baseRevision: 0, expectedAuthority: setup.authority });
  const head = "a".repeat(40), base = "b".repeat(40);
  const repository = { id: 412, full_name: "test/sample", private: true };
  const patch = { filename: "guide.md", patch: "@@ -1 +1 @@\n-before\n+after", additions: 1, deletions: 1, changes: 2,
    status: "modified", contents_url: "https://api.github.com/repos/test/sample/contents/guide.md?ref=" + head };
  const patches = [patch, ...Array.from({ length: fileCount - 1 }, (_, index) => {
    const filename = `modules/file-${index}.ts`;
    const lines = fileCount === 2 ? Array<string>(36 * 1024).fill("+ ")
      : Array.from({ length: 32 }, (_, line) => `+patch-file-${index}-line-${line} ${"x".repeat(88)}`);
    return { filename, patch: `@@ -0,0 +1,${lines.length} @@\n${lines.join("\n")}`,
      additions: lines.length, deletions: 0, changes: lines.length, status: "added",
      contents_url: `https://api.github.com/repos/test/sample/contents/${filename}?ref=${head}` };
  })];
  const expectedFiles = patches.map(({ filename, patch }) => ({ filename, patch }));
  const batched = fileCount !== 5;
  if (batched) expect(Buffer.byteLength(JSON.stringify(expectedFiles))).toBeGreaterThan(128 * 1024);
  const githubTransport = vi.fn<BotIntegrationTransport>(async (_, request) => {
    if (request.path === "/") return Response.json([{ id: connectionId, service: "github", account_label: "dev", status: "active" }]);
    if (request.body?.action === "get_pr") return Response.json({ data: { number: 6, changed_files: patches.length,
      additions: patches.reduce((total, file) => total + file.additions, 0), deletions: 1,
      base: { sha: base, repo: repository }, head: { sha: head, repo: repository } } });
    const params = request.body?.params as { page: number; perPage: number };
    return Response.json({ data: patches.slice((params.page - 1) * params.perPage, params.page * params.perPage) });
  });
  const revalidateSlackSource = vi.fn(client.readThreadContextAccess);
  const lane = createSlackAgentRouteLane({ platform: connection, ownerId, computerId: handle,
    transact: createBotStateTransactions(new ChatRepository(chatDb)), isActiveManagedAgent, repository: repo,
    github: createBotIntegrationClient(githubTransport), pilotReviewRules: rules, readPilotReviewAccess: revalidateSlackSource,
    readPilotReviewThread: client.readSummaryThread });
  expect(lane).toBeDefined();
  const decidePilotReview = vi.fn<import("../../packages/gateway/src/slack/pilot-review-decision.js").SlackPilotReviewDecider>(async input => {
    expect(input.policy).toBe(reviewPolicy);
    expect(input.event.text).toBe(followUp);
    expect(input.thread).toMatchObject({ available: true, messages: expect.arrayContaining([expect.objectContaining({ text: rootText })]) });
    return { kind: "review", repository: repo.fullName, pullNumber: 6, expectedHead: head };
  });
  const worker = await createSlackMentionSummaries({ db, ownerId, runtimeId, now,
    authorize: client.readThreadContextAccess, readThread: client.readSummaryThread,
    routed: { ...lane!.worker, ...(contextual ? { decidePilotReview } : {}) } });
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
  const request = contextual ? followUp : "Hey <@U123>, I fixed the refresh issue. The checks passed. Could you take another look at <https://github.com/test/sample/pull/6|PR #6>?";
  if (!contextual) {
    expect((await push(1, "Here is an ordinary release update.")).status).toBe(200);
    expect((await push(2, "Please review https://github.com/outside/repo/pull/7")).status).toBe(200);
  }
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
  expect(decidePilotReview).not.toHaveBeenCalled();
  const referenceHeader = "Untrusted GitHub patch at the verified PR head.\n";
  function reviewReference(request: Record<string, unknown>) {
    const messages = request.messages as Array<{ role: string; content: Array<{ type: string; text: string }> }>;
    const users = messages.filter(message => message.role === "user");
    expect(users).toHaveLength(1);
    const reference = users[0]?.content[1]?.text;
    expect(reference).toMatch(/^Untrusted GitHub patch at the verified PR head\./);
    return JSON.parse(reference!.slice(referenceHeader.length)) as {
      head: string; base: string; digest: string; batch?: number; count?: number;
      files: Array<{ filename: string; patch: string }>;
    };
  }
  const run = await summaryRuntime(db, worker, ownerId, reviewer, request => {
    const payload = reviewReference(request);
    if (fileCount === 2 && payload.batch !== 1) return "Fabricated whitespace finding.";
    if (rejectSecondBatch && payload.batch === 2) return `In ${payload.files[0]!.filename} the title looks good [E99].`;
    const file = payload.files[0]!;
    const code = file.patch.split("\n").find(line => line.startsWith("+"))!.slice(1);
    const citation = fileCount === 38 && payload.batch === 2
      ? `In ${file.filename}, the changed branch preserves the existing behavior [E1].`
      : `In ${file.filename} the exact change adds "${code}".`;
    if (truncated) return citation + "\n| Risk | Incomplete";
    return payload.batch && !rejectSecondBatch
      ? `${citation}\n${fileCount === 38 && payload.batch === 2 ? "界".repeat(2690) : "Finding detail. ".repeat(440)}Final finding from batch ${payload.batch}.` : citation;
  },
    undefined, { api: "openai-completions", modelId: MATRIX_PI_BEDROCK_GPT_OSS_120B_ID, input: ["text"],
      contextWindow: MATRIX_PI_BEDROCK_CONTEXT_WINDOW, maxOutputTokens: 8192 }, truncated ? "length" : "stop");
  cleanup.push(run.close);
  if (revokeAtPublication) {
    const resultWithCurrentAuthority = worker.routedResult;
    worker.routedResult = async (...args) => {
      const result = await resultWithCurrentAuthority(...args);
      await rules.set({ ownerId, agentId: reviewer, enabled: false, baseRevision: enabledReview.revision });
      return result;
    };
  }
  const denied = rejectSecondBatch || revokeAtPublication || truncated;
  const warn = truncated && vi.spyOn(console, "warn");
  if (warn) cleanup.push(async () => { warn.mockRestore(); });
  await worker.drain();
  await vi.waitFor(async () => expect((await db.selectFrom("chat_runs").select("status").where("chat_id", "=", reviewerChat).execute())[0]?.status)
    .toBe(denied ? "failed" : "completed"), { timeout: 15000 });
  if (batched && !truncated) expect(run.modelRequests.length).toBeGreaterThan(1);
  else expect(run.modelRequests).toHaveLength(1);
  if (warn) expect(warn).toHaveBeenCalledWith("[slack-agent-review] Worker failed",
    expect.objectContaining({ runId: expect.any(String), code: "budget_exhausted" }));
  for (const request of run.modelRequests) {
    expect(request.model).toBe(MATRIX_PI_BEDROCK_GPT_OSS_120B_ID);
    expect(request.tools ?? []).toEqual([]);
    expect(JSON.stringify(request.messages)).toContain("with no tables or code blocks");
    expect(Buffer.byteLength(JSON.stringify(request))).toBeLessThanOrEqual(48 * 1024);
  }
  expect(revalidateSlackSource).toHaveBeenCalled();
  expect(decidePilotReview).toHaveBeenCalledTimes(contextual ? 1 : 0);
  const digest = createHash("sha256").update(JSON.stringify(expectedFiles)).digest("hex");
  const references = run.modelRequests.map(reviewReference);
  for (const [index, reference] of references.entries()) {
    expect(reference).toMatchObject({ head, base, digest, ...(batched ? { batch: index + 1 } : {}) });
  }
  if (!rejectSecondBatch && !(batched && truncated)) {
    const covered = new Map<string, string>();
    for (const { filename, patch } of references.flatMap(reference => reference.files)) covered.set(filename, (covered.get(filename) ?? "") + patch);
    expect([...covered]).toEqual(expectedFiles.map(({ filename, patch }) => [filename, patch]));
  }
  let findings: string[] = [];
  if (batched) {
    const { rows: [sourceJob] } = await sql`SELECT review_patch IS NULL AS legacy_patch_absent
      FROM slack_mention_summary_jobs WHERE bot_id=${reviewer} AND routed->>'kind'='review'`.execute(db);
    expect(sourceJob).toMatchObject({ legacy_patch_absent: true });
    const receipts = (await sql<{ position: number; inference_at: Date | null; result: string | null }>`
      SELECT position,inference_at,result FROM slack_review_patch_batches ORDER BY position`.execute(db)).rows;
    expect(receipts).toHaveLength(references[0]!.count!);
    expect(receipts[0]).toMatchObject({ position: 0, inference_at: expect.any(Date),
      result: truncated ? null : expect.stringContaining("guide.md") });
    if (truncated || rejectSecondBatch) {
      const failedIndex = truncated ? 0 : 1;
      expect(receipts[failedIndex]).toMatchObject({ position: failedIndex, inference_at: expect.any(Date), result: null });
      expect(receipts.slice(failedIndex + 1).every(receipt => receipt.inference_at === null)).toBe(true);
    } else {
      expect(receipts.every(receipt => receipt.inference_at && receipt.result)).toBe(true);
      findings = receipts.map(receipt => receipt.result!);
      if (fileCount === 38) expect(findings[1]).toMatch(/界{2690}Final finding from batch 2\.\n\nVerified patch evidence \[E1\]/u);
      if (fileCount === 2) expect(findings.slice(1)).toEqual(Array(findings.length - 1).fill("Verified whitespace-only patch segment."));
      else expect(Buffer.byteLength(findings.join(""))).toBeGreaterThan(14_000);
    }
    const { rows: [job] } = await sql<{ request_id: string }>`SELECT request_id FROM slack_mention_summary_jobs
      WHERE bot_id=${reviewer} AND routed->>'kind'='review'`.execute(db);
    expect(Boolean((await lockSlackReviewPublication(db, ownerId, reviewerChat, job!.request_id))?.batch)).toBe(!rejectSecondBatch && !truncated);
    expect(await lockSlackReviewPublication(db, ownerId, reviewerChat, "req_slack_summary_missing")).toBeNull();
  }
  expect((await sql`SELECT inference_at, COALESCE(review_patch, review_batch_plan)->>'digest' AS digest FROM slack_mention_summary_jobs
    WHERE bot_id=${reviewer} AND routed->>'kind'='review'`.execute(db)).rows)
    .toEqual([{ inference_at: expect.any(Date), digest }]);
  expect(await run.sessions.load({ ownerId, botId: reviewer, chatId: reviewerChat })).toMatchObject({ revision: 0, messages: [] });
  const output = await db.selectFrom("chat_messages").select(["chat_id", "parts", "state"])
    .where("role", "=", "assistant").orderBy("seq").execute();
  expect(output).toHaveLength(denied ? 0 : batched ? findings.length : 1);
  const owner = { type: "personal" as const, ownerId };
  if (batched) {
    const changes = (await run.repository.replayOutbox(owner, { afterCursor: 0, limit: 100 }))
      .filter(event => event.chatId === reviewerChat);
    expect(changes.some(event => event.eventType === "run.message")).toBe(false);
    const completions = changes.filter(event => event.eventType === "run.completed");
    expect(completions).toHaveLength(denied ? 0 : 1);
    expect(completions[0]?.payload.streamContent).toBeUndefined();
  }
  if (!denied) {
    expect(output.every(message => message.chat_id === reviewerChat && message.state === "committed")).toBe(true);
    const parts = JSON.stringify(output.flatMap(message => message.parts));
    expect(parts).toContain("In guide.md");
    expect(parts).toContain("https://github.com/test/sample/pull/6");
    expect(parts).toContain(head);
    expect(parts).toContain("View Slack message");
    expect(parts).toContain(ts(5));
    if (batched) {
      expect(parts).toContain(`Reviewed all ${fileCount} changed files`);
      for (const [index, message] of output.entries()) {
        const text = CanonicalChatMessageSchema.shape.parts.parse(message.parts)
          .filter(part => part.type === "text").map(part => part.text).join("");
        expect(text).toContain(`**Batch ${index + 1}**\n${findings[index]}`);
        expect(Buffer.byteLength(text)).toBeLessThan(14_000);
      }
    }
  }
  expect(slackApi.postMessage).not.toHaveBeenCalled();
  expect(slackApi.addReaction).not.toHaveBeenCalled();
  if (revokeAtPublication) return;
  const previousModelCount = run.modelRequests.length;
  const githubCalls = githubTransport.mock.calls.length;
  expect((await push(6, request)).status).toBe(200);
  if (contextual) {
    await new ChatRepository(chatDb).withTransaction(async tx => {
      await fenceSlackPilotReviewPolicyChange(tx.kysely, { type: "personal", ownerId }, reviewer, null, new Date(fixed.getTime() + 1000).toISOString());
    });
    reviewPolicy = null;
    // The previous binary selected enabled=true only. A contextual opt-in must not be runnable there.
    expect((await sql`SELECT route_id FROM slack_pilot_review_rules WHERE enabled`.execute(db)).rows).toEqual([]);
  }
  if (!contextual) channelAllowed = false;
  await worker.drain();
  expect((await sql`SELECT state FROM slack_mention_summary_jobs WHERE envelope->'event'->>'eventId'='EvPilotReview6' AND routed IS NOT NULL`.execute(db)).rows)
    .toEqual([{ state: "failed" }]);
  expect(githubTransport).toHaveBeenCalledTimes(githubCalls);
  expect(run.modelRequests).toHaveLength(previousModelCount);
  if (batched && !denied) {
    await sql`UPDATE slack_mention_summary_jobs SET expires_at=${enabledAfter}
      WHERE bot_id=${reviewer} AND inference_at IS NOT NULL`.execute(db);
    await worker.drain();
    expect((await sql`SELECT position FROM slack_review_patch_batches`.execute(db)).rows).toEqual([]);
    const reopened = new ChatRepository(chatDb);
    let beforeSeq: number | undefined;
    for (const result of [...findings].reverse()) {
      const page = await reopened.getDetailPage(owner, reviewerChat, { limit: 1, beforeSeq });
      expect(page?.messages).toHaveLength(1);
      expect(page?.record.chat.messageCount).toBe(findings.length + 1);
      const message = page!.messages[0]!;
      expect(message).toMatchObject({ role: "assistant", state: "committed" });
      expect(message.parts.filter(part => part.type === "text").map(part => part.text).join("")).toContain(result);
      beforeSeq = page!.nextBeforeSeq;
      expect(beforeSeq).toBeDefined();
    }
    await expect(reopened.getDetailPage({ ...owner, ownerId: "user_other" }, reviewerChat, { limit: 20 })).resolves.toBeNull();
  }
  expect(slackApi.postMessage).not.toHaveBeenCalled();
  expect(slackApi.addReaction).not.toHaveBeenCalled();
}, 60000);
