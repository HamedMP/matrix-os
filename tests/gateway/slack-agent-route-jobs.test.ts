import { createHash } from "node:crypto";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { sql, type Kysely } from "kysely";
import { createBotIntegrationClient, type BotIntegrationTransport } from "../../packages/gateway/src/bots/integration-client.js";
import { createSlackMentionSummaries } from "../../packages/gateway/src/slack/mention-summary.js";
import type { RoutedSlackDependencies } from "../../packages/gateway/src/slack/agent-route-jobs.js";
import { createSlackAgentRouteResolver, createSlackWorkspaceRouteResolver, type RoutedSlackEvent } from "../../packages/gateway/src/slack/agent-routes.js";
import { createBotStateTransactions } from "../../packages/gateway/src/bots/events.js";
import { bootstrapChatSharing } from "../../packages/gateway/src/chat/sharing.js";
import type { ChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createChatAgentRecipeResolver } from "../../packages/gateway/src/chat/agent-recipe.js";
import { MATRIX_BOT_SELECTION } from "@matrix-os/contracts";
import { registerOwnerSlack } from "../../packages/gateway/src/startup/slack-owner.js";
import { createBotStateDatabase, createRealBotStateDatabase, insertChat } from "./bots/bot-state-support.js";
import { summaryRuntime } from "./slack-summary-runtime-support.js";

const ownerId = "user_route_test", runtimeId = "dev_route_test", teamId = "T123", appId = "A123", senderId = "U123";
const date = new Date(Date.now() - 30_000);
const ts = String(Math.floor(Date.now() / 1000)) + ".000001";
const head = "a".repeat(40), base = "b".repeat(40);
const github = { id: 328, full_name: "test/sample", private: true };
const metadata = { number: 6, changed_files: 1, additions: 1, deletions: 1, base: { sha: base, repo: github }, head: { sha: head, repo: github } };
const repositories = [{ id: "gh_conn", service: "github", account_label: "dev", status: "active" }];
const patch = {
  filename: "guide.md", patch: "@@ -1 +1 @@\n-before\n+after", changes: 2, additions: 1, deletions: 1, status: "modified",
  contents_url: "https://api.github.com/repos/test/sample/contents/guide.md?ref=" + head
};
const close: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const fn of close.splice(0).reverse()) await fn(); });

async function pilotReviewFixture(now = new Date(), contextualPolicy?: string) {
  const { db, destroy } = await (process.env.MATRIX_TEST_POSTGRES_URL ? createRealBotStateDatabase() : createBotStateDatabase());
  close.push(destroy);
  const text = contextualPolicy ? "Could you check this again?" : "Could someone review <https://github.com/test/sample/pull/6|the change>?";
  const chatId = "chat_pilot", botId = "bot_pilot12345678", channelId = "C555", grantId = "a".repeat(64);
  const eventTs = (n: number) => `${Math.floor(now.getTime() / 1000)}.${String(n).padStart(6, "0")}`;
  const attestation = { version: 1 as const, ownerMention: false, proof: "b".repeat(64), textDigest: createHash("sha256").update(text).digest("hex") };
  const envelope = (n = 1) => ({ ownerId, runtimeId, chatId, botId, grantId, source: attestation,
    event: { channelId, userId: senderId, appId, teamId, ts: eventTs(n), threadTs: eventTs(contextualPolicy ? 0 : n), eventId: "EvPilotReview" + n, text } });
  const reviewer = "bot_reviewer12345678", reviewerChat = "chat_reviewer";
  await insertChat(db, reviewerChat, ownerId);
  const enabledAfter = new Date(now.getTime() - 30_000).toISOString();
  await db.insertInto("bot_chat_bindings").values({ owner_id: ownerId, bot_id: reviewer, chat_id: reviewerChat,
    kind: "direct", created_at: new Date(enabledAfter), removed_at: null }).execute();
  const policy = { ...(contextualPolicy ? { reviewPolicy: contextualPolicy } : {}), ownerId, runtimeId, agentId: reviewer, chatId: reviewerChat, appId, teamId, channelId,
    bindingCreatedAt: enabledAfter, pilotBotId: botId, pilotChatId: chatId, pilotGrantId: grantId,
    enabled: true, enabledAfter, routeId: "sprule_" + "d".repeat(32), revision: 1,
    github: { repositoryId: "328", fullName: "test/sample", grantId: "rgr_" + "c".repeat(32), revision: 1, connectionId: "github-developer:412" } };
  const resolve = vi.fn(async ({ event }: ReturnType<typeof envelope>) => ({ ownerId, runtimeId, agentId: reviewer, chatId: reviewerChat, channelId, appId, teamId,
    sourceId: grantId, senderId, routeId: policy.routeId, revision: policy.revision, kind: "review" as const, github: policy.github,
    pilotReview: { rule: policy, access: { ownerId, runtimeId, chatId, botId, grantId,
      source: { ...attestation, ts: event.ts, threadTs: event.threadTs, eventId: event.eventId, userId: senderId } } } }));
  const routedEvent = (n: number): RoutedSlackEvent => ({
    ownerId, runtimeId, appId, teamId, channelId: "C456", installationGeneration: 1, sourceId: "1".repeat(64),
    eventId: "EvRegular" + n, userId: senderId, ts: eventTs(n), threadTs: eventTs(n), text: "Regular engineering update.",
  });
  const resolveRegular = async (event: RoutedSlackEvent) => ({
    ownerId, runtimeId, appId, teamId, channelId: event.channelId, installationGeneration: event.installationGeneration,
    sourceId: event.sourceId, senderId, chatId: reviewerChat, agentId: reviewer, routeId: "rgr_" + "a".repeat(32),
    revision: 1, kind: "summary" as const,
  });
  const membership = vi.fn(async () => true), current = vi.fn(async () => true);
  const inventory = vi.fn<ReturnType<typeof createBotIntegrationClient>["inventory"]>(async () => []);
  const call = vi.fn<ReturnType<typeof createBotIntegrationClient>["call"]>(async () => ({ data: null }));
  const decidePilotReview = vi.fn<NonNullable<import("../../packages/gateway/src/slack/agent-route-jobs.js").RoutedSlackDependencies["decidePilotReview"]>>();
  const publishChatNotice = vi.fn<NonNullable<import("../../packages/gateway/src/slack/agent-route-jobs.js").RoutedSlackDependencies["publishChatNotice"]>>();
  const rootText = "Initial request for #6: <https://github.com/test/sample/pull/6>";
  const readPilotThread = vi.fn(async () => ({ available: true as const, untrusted: true as const, partial: false,
    channel: { id: channelId, name: "tech" }, recipientUserId: senderId, messages: [
      { user: senderId, ts: eventTs(0), text: rootText },
      { user: senderId, ts: eventTs(1), thread_ts: eventTs(0), text },
    ] }));
  async function openWorker() {
    const worker = await createSlackMentionSummaries({ db, ownerId, runtimeId, now: () => now, authorize: async () => false, readThread: async () => null,
      routed: { resolve: resolveRegular, resolvePilotReview: resolve, current, verifySource: membership, github: { inventory, call }, decidePilotReview, readPilotThread, publishChatNotice } });
    close.push(worker.close);
    return worker;
  }
  const worker = await openWorker();
  return { db, envelope, routedEvent, reviewer, reviewerChat, resolve, membership, current, inventory, call, worker, openWorker, decidePilotReview, readPilotThread, rootText, publishChatNotice };
}

it("deduplicates signed pilot review jobs and denies altered text before querying authority", async () => {
  const { db, envelope: makeEnvelope, reviewer, reviewerChat, resolve, membership, inventory, call, worker } = await pilotReviewFixture();
  const envelope = makeEnvelope();
  const { event } = envelope;
  const count = async () => (await sql`SELECT id FROM slack_mention_summary_jobs WHERE routed->>'kind'='review'`.execute(db)).rows.length;
  expect(await worker.receivePilotReview({ ...envelope, event: { ...event, text: "Modified after signing" } })).toBe(false);
  expect(resolve).not.toHaveBeenCalled();
  expect(await worker.receivePilotReview(envelope)).toBe(true);
  expect(await worker.receivePilotReview(envelope)).toBe(true);
  expect(await count()).toBe(1);
  expect(membership).not.toHaveBeenCalled();
  expect(inventory).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();
  expect((await sql`SELECT bot_id,chat_id,envelope FROM slack_mention_summary_jobs WHERE routed->>'kind'='review'`.execute(db)).rows)
    .toEqual([{ bot_id: reviewer, chat_id: reviewerChat, envelope }]);
}, 60_000);

it("uses a confirmed policy and signed thread to resolve a linkless request once before reading the scoped PR", async () => {
  const policy = "Check explicit requests from this thread and return review to my private Chat.";
  const { db, worker, envelope, inventory, call, reviewerChat, decidePilotReview, readPilotThread, rootText } =
    await pilotReviewFixture(new Date(), policy);
  decidePilotReview.mockResolvedValue({ kind: "review", repository: "test/sample", pullNumber: 6, expectedHead: head });
  inventory.mockResolvedValue([{ service: "github", connectionId: "github-developer:412", label: "dev" }]);
  call.mockImplementation(async (_owner, request) => ({ data: request.action === "get_pr" ? metadata : [patch] }));
  const submit = vi.fn(async () => ({ runId: "run_contextual_review" }));
  worker.attach(submit);

  expect(await worker.receivePilotReview(envelope())).toBe(true);
  expect(await worker.receivePilotReview(envelope())).toBe(true);
  expect(readPilotThread).not.toHaveBeenCalled();
  await worker.drain();

  expect(decidePilotReview).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    policy, event: expect.objectContaining({ text: "Could you check this again?" }),
    thread: expect.objectContaining({ messages: expect.arrayContaining([expect.objectContaining({ text: rootText })]) }),
  }));
  expect(readPilotThread).toHaveBeenCalledOnce();
  expect(call).toHaveBeenCalledTimes(3);
  expect(call.mock.calls.every(([, request]) => request.params.repo === "test/sample" && request.params.pullNumber === 6)).toBe(true);
  expect(submit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chatId: reviewerChat }));
  expect((await sql<{ decision: unknown }>`SELECT review_decision AS decision FROM slack_mention_summary_jobs`.execute(db)).rows[0]?.decision)
    .toMatchObject({ kind: "review", repository: "test/sample", pullNumber: 6, expectedHead: head });
}, 60_000);

it("does not replay a policy decision when shutdown interrupts its response after dispatch", async () => {
  const { db, worker, openWorker, envelope, call, decidePilotReview, publishChatNotice } =
    await pilotReviewFixture(new Date(), "Review explicit thread requests.");
  decidePilotReview.mockImplementation(async ({ signal }) => {
    signal.throwIfAborted();
    const response = Promise.withResolvers<never>();
    signal.addEventListener("abort", () => response.reject(signal.reason), { once: true });
    return response.promise;
  });
  const submit = vi.fn(async () => ({ runId: "run_unexpected" }));
  worker.attach(submit);
  expect(await worker.receivePilotReview(envelope())).toBe(true);
  const draining = worker.drain();
  await vi.waitFor(() => expect(decidePilotReview).toHaveBeenCalledOnce());
  await worker.close();
  await draining;

  const restarted = await openWorker();
  restarted.attach(submit);
  expect(await restarted.receivePilotReview(envelope())).toBe(true);
  await restarted.drain();
  expect(decidePilotReview).toHaveBeenCalledOnce();
  expect(call).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  expect(publishChatNotice).not.toHaveBeenCalled();
  expect((await sql`SELECT state,review_decision_started_at,review_decision,lease FROM slack_mention_summary_jobs`.execute(db)).rows)
    .toEqual([{ state: "failed", review_decision_started_at: expect.any(Date), review_decision: null, lease: null }]);
}, 60_000);

it.each([
  { decision: { kind: "clarify" as const }, notice: "Which PR should I review? Reply with one PR link or number." },
  { decision: { kind: "review" as const, repository: "other/private", pullNumber: 41 }, notice: "I don't have read access" },
])("reports a policy decision without an authorized target in the original private Chat: $decision", async ({ decision, notice }) => {
  const { db, worker, envelope, call, inventory, reviewerChat, decidePilotReview, publishChatNotice } =
    await pilotReviewFixture(new Date(), "Review requests only.");
  decidePilotReview.mockResolvedValue(decision);
  const submit = vi.fn();
  worker.attach(submit);
  expect(await worker.receivePilotReview(envelope())).toBe(true);
  await worker.drain();
  expect(await worker.receivePilotReview(envelope())).toBe(true);
  await worker.drain();
  expect(decidePilotReview).toHaveBeenCalledOnce();
  expect(inventory).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  const messages = await db.selectFrom("chat_messages").select(["chat_id", "search_text"]).execute();
  expect(messages).toEqual([{ chat_id: reviewerChat, search_text: expect.stringContaining(notice) }]);
  const { rows: [durable] } = await sql<{ cursor: string }>`SELECT cursor FROM chat_outbox WHERE chat_id=${reviewerChat} ORDER BY cursor DESC LIMIT 1`.execute(db);
  expect(publishChatNotice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    chatId: reviewerChat, eventType: "chat.updated", cursor: Number(durable!.cursor),
  }));
}, 60_000);

it("does not read GitHub or publish after Slack access is revoked during the Agent decision", async () => {
  const { db, worker, envelope, membership, inventory, call, decidePilotReview, publishChatNotice } = await pilotReviewFixture(new Date(), "Review thread requests.");
  decidePilotReview.mockImplementation(async () => {
    membership.mockResolvedValue(false);
    return { kind: "review", repository: "test/sample", pullNumber: 6 };
  });
  const submit = vi.fn();
  worker.attach(submit);
  expect(await worker.receivePilotReview(envelope())).toBe(true);
  await worker.drain();
  expect(decidePilotReview).toHaveBeenCalledOnce();
  expect(inventory).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  expect(await db.selectFrom("chat_messages").select("id").execute()).toEqual([]);
  expect(publishChatNotice).not.toHaveBeenCalled();
  expect((await sql`SELECT state FROM slack_mention_summary_jobs`.execute(db)).rows).toEqual([{ state: "failed" }]);
}, 60_000);

it.each(["thread", "decision"] as const)("reports a %s failure before a review target was confirmed without blaming GitHub", async phase => {
  const { db, worker, envelope, inventory, call, reviewerChat, decidePilotReview, readPilotThread } =
    await pilotReviewFixture(new Date(), "Review requests only.");
  const fail = async () => { throw new Error("Private provider details."); };
  if (phase === "thread") readPilotThread.mockImplementationOnce(fail);
  else decidePilotReview.mockImplementationOnce(fail);
  const submit = vi.fn();
  worker.attach(submit);
  expect(await worker.receivePilotReview(envelope())).toBe(true);
  await worker.drain();
  expect(decidePilotReview).toHaveBeenCalledTimes(phase === "thread" ? 0 : 1);
  expect(inventory).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  const messages = await db.selectFrom("chat_messages").select(["chat_id", "search_text"]).execute();
  expect(messages).toEqual([{ chat_id: reviewerChat, search_text: expect.stringContaining("I couldn't check whether this Slack message asked for a PR review.") }]);
  expect(messages[0]?.search_text).not.toMatch(/Private provider details|diff|repository/);
  expect((await sql`SELECT state, routed_failure FROM slack_mention_summary_jobs`.execute(db)).rows)
    .toEqual([{ state: "failed", routed_failure: "review_decision_unavailable" }]);
}, 60_000);

it("tells the owner when the scoped GitHub reader cannot deliver a complete patch and retains the failure", async () => {
  const { db, worker, envelope, inventory, call, reviewerChat, decidePilotReview } = await pilotReviewFixture(new Date(), "Review thread requests.");
  decidePilotReview.mockResolvedValue({ kind: "review", repository: "test/sample", pullNumber: 6 });
  inventory.mockResolvedValue([{ service: "github", connectionId: "github-developer:412", label: "dev" }]);
  call.mockImplementation(async () => { throw new Error("Provider detail must not reach Chat"); });
  const submit = vi.fn();
  worker.attach(submit);
  expect(await worker.receivePilotReview(envelope())).toBe(true);
  await worker.drain();
  expect(call).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
  const messages = await db.selectFrom("chat_messages").select(["chat_id", "search_text"]).execute();
  expect(messages).toEqual([{ chat_id: reviewerChat, search_text: expect.stringContaining("I couldn't read a complete diff for this PR, so I didn't review it.") }]);
  expect(messages[0]?.search_text).not.toContain("Provider detail");
  expect((await sql`SELECT state, routed_failure FROM slack_mention_summary_jobs`.execute(db)).rows)
    .toEqual([{ state: "failed", routed_failure: "eligible_patch_unavailable" }]);
}, 60_000);

it("admits pilot reviews without a daily ceiling and retains the regular daily and shared pending limits", async () => {
  const now = new Date("2026-11-30T00:10:00Z");
  const { db, worker, envelope, routedEvent } = await pilotReviewFixture(now);
  for (let n = 1; n <= 25; n++)
    expect(await worker.receiveRoutedSlack(routedEvent(n))).toBe(true);
  expect(await worker.receiveRoutedSlack(routedEvent(26))).toBe(false);
  for (let n = 1; n <= 26; n++)
    expect(await worker.receivePilotReview(envelope(n))).toBe(true);
  expect(await worker.receivePilotReview(envelope(26))).toBe(true);

  // Move one regular job across UTC midnight while leaving all pilot reviews on the current day.
  await sql`UPDATE slack_mention_summary_jobs SET created_at='2026-11-29T23:59:59Z'::timestamptz
    WHERE envelope->>'eventId'='EvRegular25'`.execute(db);
  expect(await worker.receiveRoutedSlack(routedEvent(26))).toBe(true);
  expect(await worker.receiveRoutedSlack(routedEvent(27))).toBe(false);

  // Simulate yesterday's still-pending jobs and prove neither lane can exceed the shared cap.
  await sql`UPDATE slack_mention_summary_jobs SET created_at='2026-11-29T23:59:59Z'::timestamptz`.execute(db);
  await sql`INSERT INTO slack_mention_summary_jobs(id,event_key,owner_id,bot_id,chat_id,envelope,routed,request_id,state,next_at,created_at,expires_at)
    SELECT 'yesterday-' || n, 'yesterday-' || n, owner_id, bot_id, chat_id, envelope, routed, 'yesterday-' || n,
      'pending', next_at, created_at, expires_at FROM slack_mention_summary_jobs CROSS JOIN generate_series(1,48) AS n
      WHERE envelope->>'eventId'='EvRegular25'`.execute(db);
  expect((await sql<{ count: number }>`SELECT count(*)::int AS count FROM slack_mention_summary_jobs WHERE state='pending'`.execute(db)).rows[0]?.count)
    .toBe(100);
  expect(await worker.receivePilotReview(envelope(27))).toBe(false);
  expect(await worker.receiveRoutedSlack(routedEvent(27))).toBe(false);
  expect(await worker.receivePilotReview(envelope(26))).toBe(true);

  await sql`UPDATE slack_mention_summary_jobs SET state='completed' WHERE id='yesterday-1'`.execute(db);
  expect(await worker.receivePilotReview(envelope(27))).toBe(true);
}, 60_000);

it("checks the saved workspace scope before admission and rechecks channel access before private delivery", async () => {
  const { db, destroy } = await (process.env.MATRIX_TEST_POSTGRES_URL ? createRealBotStateDatabase() : createBotStateDatabase());
  close.push(destroy);
  const chatDb = db as unknown as Kysely<ChatDatabase>;
  await bootstrapChatSharing(chatDb);
  const repo = new ChatRepository(chatDb);
  const botId = "bot_workspace12345678", chatId = "chat_workspace", sourceId = "4".repeat(64);
  const source = { ownerId, runtimeId, appId, teamId, slackUserId: senderId, installationGeneration: 2,
    organizationId: "org_fixture", linkCreatedAt: date.toISOString() };
  const rule = {
    ownerId, runtimeId, botId, chatId, sourceId, source, ruleId: "swrule_" + "2".repeat(32), revision: 1, status: "active",
    bindingCreatedAt: date.toISOString(), enabledAfter: date.toISOString(),
    definition: { trigger: "new_message", cadence: { kind: "immediate" }, language: "English", focus: "Release risks." },
    selection: { kind: "all_eligible", exclude: [{ id: "C999", name: "social" }] },
  };
  for (const id of [chatId, "chat_other"]) await insertChat(db, id, ownerId);
  await db.insertInto("bot_chat_bindings").values({
    owner_id: ownerId, bot_id: botId, chat_id: chatId, kind: "direct", created_at: date, removed_at: null,
  }).execute();
  const permission = vi.fn(async () => true);
  const history = vi.fn(async () => null);
  const worker = await createSlackMentionSummaries({ db, ownerId, runtimeId, authorize: async () => false, readThread: history,
    routed: createSlackWorkspaceRouteResolver({ ownerId, runtimeId, transact: createBotStateTransactions(repo),
      verifyChannel: permission, isActiveManagedAgent: async () => true }) });
  close.push(worker.close);
  const run = await summaryRuntime(db, worker, ownerId, botId, "Release risk confirmed.");
  close.push(run.close);
  const event = { ownerId, runtimeId, appId, teamId, installationGeneration: 2, workspace: source, workspaceOwnerMention: false,
    sourceId, channelId: "G456", eventId: "EvWorkspace", userId: "U456", text: "Confirmed shipping risk.",
    workspaceCheckedAt: new Date().toISOString(), ts, threadTs: ts };
  expect(await worker.receiveRoutedSlack(event)).toBe(false);
  expect(permission).not.toHaveBeenCalled();
  await sql`INSERT INTO slack_workspace_summary_rules(rule_id,owner_id,runtime_id,app_id,team_id,bot_id,chat_id,
    binding_created_at,source_id,revision,status,document) VALUES(${rule.ruleId},${ownerId},${runtimeId},${appId},${teamId},
    ${botId},${chatId},${date},${sourceId},1,'active',${JSON.stringify(rule)}::jsonb)`.execute(db);
  expect(await worker.receiveRoutedSlack({ ...event, channelId: "C999" })).toBe(false);
  expect(permission).not.toHaveBeenCalled();
  await expect(worker.receiveRoutedSlack({ ...event, workspaceCheckedAt: date.toISOString() })).rejects.toThrow("Slack channel access proof expired");
  expect((await sql`SELECT id FROM slack_mention_summary_jobs`.execute(db)).rows).toHaveLength(0);
  expect(await worker.receiveRoutedSlack(event)).toBe(true);
  expect(await worker.receiveRoutedSlack({ ...event, eventId: "EvWorkspaceReplay" })).toBe(true);
  await worker.drain();
  await vi.waitFor(async () => expect((await db.selectFrom("chat_runs").select("status").where("chat_id", "=", chatId).execute())[0]?.status).toBe("completed"), { timeout: 30_000 });
  expect(run.modelRequests).toHaveLength(1);
  expect(run.modelRequests[0]!.tools ?? []).toEqual([]);
  expect(JSON.stringify(run.modelRequests[0])).toContain("Release risks.");
  expect(history).not.toHaveBeenCalled();
  expect((await sql`SELECT id FROM slack_mention_summary_jobs`.execute(db)).rows).toHaveLength(1);
  const reopened = await repo.getDetailPage({ type: "personal", ownerId }, chatId, { limit: 20 });
  expect(reopened?.messages.filter(message => message.role === "assistant")).toMatchObject([{ state: "committed", parts: [
    { type: "text", text: "Release risk confirmed." },
    { type: "text", text: `\n\n[View Slack message](https://app.slack.com/client/T123/G456/${ts})` },
  ] }]);
  expect(await db.selectFrom("chat_messages").select("id").where("chat_id", "=", "chat_other").execute()).toEqual([]);
  permission.mockImplementation(async () => run.modelRequests.length < 2);
  const nextTs = `${Math.floor(Number(ts)) + 1}.000001`;
  expect(await worker.receiveRoutedSlack({ ...event, eventId: "EvWorkspaceRevoked", ts: nextTs, threadTs: nextTs,
    workspaceCheckedAt: new Date().toISOString() })).toBe(true);
  await worker.drain();
  await vi.waitFor(async () => expect(await db.selectFrom("chat_runs").select("status").where("chat_id", "=", chatId)
    .orderBy("created_at").execute()).toEqual([{ status: "completed" }, { status: "failed" }]), { timeout: 30_000 });
  expect(run.modelRequests).toHaveLength(2);
  const afterRevocation = await repo.getDetailPage({ type: "personal", ownerId }, chatId, { limit: 20 });
  expect(afterRevocation?.messages.filter(message => message.role === "assistant" && message.state === "committed"))
    .toHaveLength(1);
}, 60_000);

async function fixture() {
  const { db, destroy } = await (process.env.MATRIX_TEST_POSTGRES_URL ? createRealBotStateDatabase() : createBotStateDatabase());
  close.push(destroy);
  const chatDb = db as unknown as Kysely<ChatDatabase>;
  await bootstrapChatSharing(chatDb);
  const repo = new ChatRepository(chatDb);
  const local = createSlackAgentRouteResolver({ ownerId, runtimeId, transact: createBotStateTransactions(repo), isActiveManagedAgent: async () => true });
  let patchAvailable = true;
  const transport = vi.fn<BotIntegrationTransport>(async (_, req) => Response.json(req.path === "/" ? repositories :
    { data: req.body?.action === "get_pr" ? metadata : [{ ...patch, patch: patchAvailable ? patch.patch : undefined }] }));
  const verifySource = vi.fn<RoutedSlackDependencies["verifySource"]>(async () => true);
  async function openWorker() {
    const worker = await createSlackMentionSummaries({
      db, ownerId, runtimeId, authorize: async () => false, readThread: async () => null,
      routed: { ...local, verifySource, github: createBotIntegrationClient(transport) }
    });
    close.push(worker.close);
    return worker;
  }
  const worker = await openWorker();
  const event = (kind: "summary" | "review", overrides: Partial<RoutedSlackEvent> = {}): RoutedSlackEvent => ({
    appId, teamId, ownerId, runtimeId,
    sourceId: "1".repeat(64), installationGeneration: 1, channelId: kind === "review" ? "C123" : "C456", eventId: kind === "review" ? "EvReview" : "EvSummary",
    ts, threadTs: ts, userId: senderId, text: kind === "review" ? 'Please review https://github.com/test/sample/pull/6 at ' + head : "The release notes are ready.", ...overrides
  });
  for (const kind of ["summary", "review"] as const) {
    const chatId = "chat_" + kind, agentId = "bot_" + kind + "12345678", channelId = event(kind).channelId;
    await insertChat(db, chatId, ownerId);
    await db.insertInto("bot_chat_bindings").values({ owner_id: ownerId, bot_id: agentId, chat_id: chatId, kind: "direct", created_at: date, removed_at: null }).execute();
    const row = { owner_id: ownerId, bot_id: agentId, chat_id: chatId, binding_created_at: date, label: "Test", created_at: date, revoked_at: null };
    const repoGrantId = "rgr_" + "b".repeat(32);
    if (kind === "review") await db.insertInto("bot_resource_grants").values({
      ...row, grant_id: repoGrantId, candidate_id: "source_" + "b".repeat(48),
      connection_id: "gh_conn", kind: "github_repository", scope: JSON.stringify({ kind: "github_repository", repositoryId: "328", fullName: "test/sample" })
    }).execute();
    const route = { ownerId, runtimeId, appId, senderId, sourceId: event(kind).sourceId, installationGeneration: 1, kind, ...(kind === "review" ? { repoGrantId } : {}) };
    await db.insertInto("bot_resource_grants").values({
      ...row, grant_id: "rgr_" + (kind === "review" ? "c" : "d").repeat(32), candidate_id: "source_" + (kind === "review" ? "c" : "d").repeat(48),
      connection_id: "slack_test", kind: "slack_channel", scope: JSON.stringify({ kind: "slack_channel", teamId, channelId, route })
    }).execute();
  }
  return { db, worker, openWorker, event, transport, verifySource, repo, noPatch() { patchAvailable = false; } };
}

it.each(["review", "summary"] as const)("cancels an active Slack %s provider read on shutdown and delivers once after restart", async kind => {
  const { db, worker, openWorker, event, transport, verifySource } = await fixture();
  const botId = `bot_${kind}12345678`, chatId = `chat_${kind}`;
  const verdict = kind === "review" ? "guide.md replaces before with after." : "The release notes are ready.";
  let interrupted: AbortSignal | undefined;
  let releaseFixture: (() => void) | undefined;
  function hold<T>(signal: AbortSignal) {
    signal.throwIfAborted();
    const pending = Promise.withResolvers<T>();
    interrupted = signal;
    signal.addEventListener("abort", () => pending.reject(signal.reason), { once: true });
    releaseFixture = () => pending.reject(new Error("Release the fixture response after a failed shutdown assertion"));
    return pending.promise;
  }
  const originalRun = await summaryRuntime(db, worker, ownerId, botId, verdict);
  close.push(originalRun.close);
  expect(await worker.receiveRoutedSlack(event(kind))).toBe(true);
  if (kind === "review") {
    const reply = transport.getMockImplementation()!;
    transport.mockImplementation((owner, request) => request.body?.action === "list_pr_files" && !interrupted
      ? hold<Response>(request.signal) : reply(owner, request));
  } else {
    verifySource.mockImplementationOnce(async (_route, signal) => hold<boolean>(signal));
  }

  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const runtime = registerOwnerSlack({ app: new Hono(), ownerId, authority: { authorize: vi.fn() }, summaries: worker });
  try {
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(interrupted).toBeDefined());
    const shutdown = runtime.close();
    expect(interrupted?.aborted).toBe(true);
    await shutdown;
  } finally {
    if (!interrupted?.aborted) releaseFixture?.();
    await runtime.close();
    vi.useRealTimers();
  }

  expect(originalRun.modelRequests).toHaveLength(0);
  const states = () => sql<{ request_id: string }>`
    SELECT request_id,state,review_started_at,lease,review_patch,review_batch_plan FROM slack_mention_summary_jobs`.execute(db);
  const [saved] = (await states()).rows;
  expect(saved).toMatchObject({ state: "pending", review_started_at: null, lease: null, review_patch: null, review_batch_plan: null });
  expect(await db.selectFrom("chat_runs").select("status").execute()).toEqual([]);
  expect(await db.selectFrom("chat_messages").select("id").where("role", "=", "assistant").execute()).toEqual([]);

  const restarted = await openWorker();
  const resumedRun = await summaryRuntime(db, restarted, ownerId, botId, verdict);
  close.push(resumedRun.close);
  expect(await restarted.receiveRoutedSlack(event(kind))).toBe(true);
  await restarted.drain();
  await vi.waitFor(async () => expect(
    await db.selectFrom("chat_runs").select(["chat_id", "status"]).execute(),
  ).toEqual([{ chat_id: chatId, status: "completed" }]), { timeout: 20_000 });
  await restarted.drain();
  expect((await states()).rows).toEqual([expect.objectContaining({
    state: "completed", request_id: saved?.request_id,
  })]);
  expect(resumedRun.modelRequests).toHaveLength(1);
  expect(JSON.stringify(resumedRun.modelRequests[0])).toContain(kind === "review" ? "+after" : verdict);
  expect(await db.selectFrom("chat_messages").select(["chat_id", "search_text"]).where("role", "=", "assistant").execute())
    .toEqual([{ chat_id: chatId, search_text: expect.stringContaining(verdict) }]);
}, 60_000);

it("rejects wrong repo, unlinked Agent, wrong channel and sender without provider reads or a job", async () => {
  const f = await fixture();
  await f.worker.receiveRoutedSlack(f.event("review", { text: "Review https://github.com/other/repo/pull/6" }));
  await f.worker.receiveRoutedSlack(f.event("review", { channelId: "C404" }));
  await f.worker.receiveRoutedSlack(f.event("summary", { text: f.event("review").text }));
  await f.worker.receiveRoutedSlack(f.event("review", { userId: "U404" }));
  await f.db.updateTable("bot_chat_bindings").set({ removed_at: new Date() }).where("chat_id", "=", "chat_review").execute();
  await f.worker.receiveRoutedSlack(f.event("review"));
  expect((await sql`select * from slack_mention_summary_jobs`.execute(f.db)).rows).toHaveLength(0);
  expect(f.transport).not.toHaveBeenCalled();
  expect(f.verifySource).not.toHaveBeenCalled();
});

it("rejects a review when another live Bot also owns the destination Chat before any external read", async () => {
  const f = await fixture();
  await f.db.insertInto("bot_chat_bindings").values({
    owner_id: ownerId, bot_id: "bot_other12345678", chat_id: "chat_review", kind: "direct", created_at: date, removed_at: null,
  }).execute();
  expect(await f.worker.receiveRoutedSlack(f.event("review"))).toBe(false);
  expect((await sql`SELECT id FROM slack_mention_summary_jobs`.execute(f.db)).rows).toHaveLength(0);
  expect(f.verifySource).not.toHaveBeenCalled();
  expect(f.transport).not.toHaveBeenCalled();
});

it("rejects a grant withdrawn while verifying membership, before creating a job", async () => {
  const f = await fixture();
  f.verifySource.mockImplementationOnce(async () => {
    await f.db.updateTable("bot_resource_grants").set({ revoked_at: new Date() }).where("kind", "=", "github_repository").execute();
    return true;
  });
  expect(await f.worker.receiveRoutedSlack(f.event("review"))).toBe(false);
  expect(f.verifySource).toHaveBeenCalledOnce();
  expect((await sql`SELECT id FROM slack_mention_summary_jobs`.execute(f.db)).rows).toHaveLength(0);
  expect(f.transport).not.toHaveBeenCalled();
});

it("delivers two signed-source jobs to their individual direct Chats, with one patch read for duplicate events", async () => {
  const f = await fixture();
  const summary = await summaryRuntime(f.db, f.worker, ownerId, "bot_summary12345678", "Release notes are ready.");
  close.push(summary.close);
  const summaryEvent = f.event("summary", { text: "The release notes are ready. https://unrelated.invalid/wrong-message" });
  expect(await f.worker.receiveRoutedSlack(summaryEvent)).toBe(true);
  expect(await f.worker.receiveRoutedSlack({ ...summaryEvent, eventId: "EvSummaryReplay" })).toBe(true);
  await f.worker.drain();
  await vi.waitFor(async () => expect((await f.db.selectFrom("chat_runs").select("status").where("chat_id", "=", "chat_summary").execute())[0]?.status).toBe("completed"), { timeout: 30_000 });
  await f.worker.drain();
  expect(summary.modelRequests).toHaveLength(1);
  expect(f.transport).not.toHaveBeenCalled();
  const review = await summaryRuntime(f.db, f.worker, ownerId, "bot_review12345678", "guide.md changes the label from before to after. No blocking issue.");
  close.push(review.close);
  await f.worker.receiveRoutedSlack(f.event("review"));
  await f.worker.receiveRoutedSlack(f.event("review"));
  await f.worker.receiveRoutedSlack(f.event("review", { eventId: "EvReplay" }));
  await f.worker.drain();
  await vi.waitFor(async () => expect((await f.db.selectFrom("chat_runs").select("status").where("chat_id", "=", "chat_review").execute())[0]?.status).toBe("completed"), { timeout: 30_000 });
  await f.worker.drain();
  const runs = await f.db.selectFrom("chat_runs").select("chat_id").execute();
  expect(runs.map(r => r.chat_id).sort()).toEqual(["chat_review", "chat_summary"]);
  expect(f.transport.mock.calls.map(([, r]) => r.body?.action)).toEqual([undefined, "get_pr", "list_pr_files", "get_pr"]);
  expect(review.modelRequests).toHaveLength(1);
  const body = JSON.stringify(review.modelRequests[0]);
  expect(body).toContain("+after");
  expect(body).not.toContain("release notes");
  expect(review.modelRequests[0]!.tools ?? []).toEqual([]);
  const output = async (chatId: string) => JSON.stringify(await f.db.selectFrom("chat_messages").select("parts").where("role", "=", "assistant").where("chat_id", "=", chatId).execute());
  expect(await output("chat_review")).toContain("guide.md changes");
  expect(await output("chat_review")).toContain(head);
  expect(await output("chat_review")).not.toContain("app.slack.com");
  const summaryMessage = {
    role: "assistant", state: "committed", parts: [
      { type: "text", text: "Release notes are ready." },
      { type: "text", text: `\n\n[View Slack message](https://app.slack.com/client/T123/C456/${ts})` },
    ],
  };
  const reopened = await f.repo.getDetailPage({ type: "personal", ownerId }, "chat_summary", { limit: 20 });
  expect(reopened?.messages.filter(message => message.role === "assistant")).toMatchObject([summaryMessage]);
  const completed = await f.db.selectFrom("chat_outbox").select("payload").where("chat_id", "=", "chat_summary")
    .where("event_type", "=", "run.completed").executeTakeFirstOrThrow();
  expect(completed.payload).toMatchObject({ streamContent: { messages: expect.arrayContaining([expect.objectContaining(summaryMessage)]) } });
  expect((await sql`select state from slack_mention_summary_jobs`.execute(f.db)).rows).toEqual([{ state: "completed" }, { state: "completed" }]);
}, 40000);

it("delivers a PR review while another Chat has Slack work queued behind a Run waiting for input", async () => {
  const f = await fixture();
  const chatId = "chat_summary";
  const owner = { type: "personal", ownerId } as const;
  const verdict = "guide.md changes the label from before to after. No blocking issue.";
  const runtime = await summaryRuntime(f.db, f.worker, ownerId, "bot_summary12345678", verdict, {
    agents: {
      get: async (scope, id) => scope.ownerId === ownerId && ["bot_summary12345678", "bot_review12345678"].includes(id)
        ? { id, name: "Private Agent", description: "", instructions: "", archived: false, selection: MATRIX_BOT_SELECTION,
          recipeRef: { recipeId: "personal-assistant", version: "2026-09-30.1" }, revision: 1,
          createdAt: date.toISOString(), updatedAt: date.toISOString() }
        : null,
      matchesCreationHash: async () => false,
    },
    customRecipes: createChatAgentRecipeResolver({ skillsRoot: "/fixture", services: [] }),
  });
  close.push(runtime.close);
  const release = runtime.holdOrdinary();
  const foregroundStatus = async () => (await f.repo.get(owner, chatId))?.activeRun?.status;
  try {
    const detail = await f.repo.get(owner, chatId);
    const { run } = await runtime.canonical.admitTurn({ userId: ownerId, source: "jwt" }, owner, chatId, {
      clientRequestId: "req_foreground_summary",
      baseRevision: detail!.chat.revision,
      parts: [{ type: "text", text: "Keep this Chat busy" }],
      selection: { instanceId: "matrix_bot_default", model: "auto" },
      interactionMode: "default",
      permissionMode: "supervised",
    });
    await vi.waitFor(async () => expect(await foregroundStatus()).toBe("running"));
    await f.repo.appendRunActivities(owner, chatId, run.id, [{
      id: "activity_summary_input",
      chatId,
      runId: run.id,
      occurredAt: new Date().toISOString(),
      type: "input.requested",
      requestId: "input_summary_foreground",
      title: "Choose a release",
    }]);
    expect(await foregroundStatus()).toBe("waiting_for_input");
    expect(await f.worker.receiveRoutedSlack(f.event("summary"))).toBe(true);
    await f.worker.drain();
    const queue = () => f.db.selectFrom("chat_queued_turns").select("status").where("chat_id", "=", chatId).execute();
    expect(await queue()).toEqual([{ status: "queued" }]);

    const laterTs = `${Math.floor(Number(ts)) + 1}.000001`;
    expect(await f.worker.receiveRoutedSlack(f.event("summary", { eventId: "EvSameChatLater", ts: laterTs, threadTs: laterTs }))).toBe(true);
    expect(await f.worker.receiveRoutedSlack(f.event("review"))).toBe(true);
    await f.worker.drain();

    expect(f.transport.mock.calls.map(([, request]) => request.body?.action)).toEqual([undefined, "get_pr", "list_pr_files", "get_pr"]);
    await vi.waitFor(async () => expect(await f.db.selectFrom("chat_runs").select("status")
      .where("chat_id", "=", "chat_review").execute()).toEqual([{ status: "completed" }]), { timeout: 30_000 });
    expect(runtime.modelRequests).toHaveLength(1);
    expect(JSON.stringify(runtime.modelRequests[0])).toContain("+after");
    const reopened = await f.repo.getDetailPage(owner, "chat_review", { limit: 20 });
    expect(reopened?.messages.find(message => message.role === "assistant")?.parts)
      .toContainEqual({ type: "text", text: expect.stringContaining(verdict) });
    await f.worker.drain();
    expect(await queue()).toEqual([{ status: "queued" }]);
    expect(await f.db.selectFrom("chat_messages").select("id").where("chat_id", "=", chatId).where("role", "=", "assistant").execute()).toEqual([]);
    expect(await foregroundStatus()).toBe("waiting_for_input");
  } finally {
    try {
      for (const queued of await f.repo.listQueuedTurns(owner, chatId)) {
        const detail = (await f.repo.get(owner, chatId))!;
        await f.repo.cancelQueuedTurn(owner, { chatId, queuedTurnId: queued.id, clientRequestId: `req_test_cleanup_${queued.id}`,
          baseRevision: detail.chat.revision, cancelledAt: new Date().toISOString() });
      }
    } finally {
      release();
    }
    await vi.waitFor(async () => expect(await foregroundStatus()).toBeUndefined());
  }
}, 60_000);

it.each(["revoke", "missing patch"])("ends before inference on %s and never retries a read", async (reason) => {
  const f = await fixture();
  expect(await f.worker.receiveRoutedSlack(f.event("review"))).toBe(true);
  if (reason === "revoke") await f.db.updateTable("bot_resource_grants").set({ revoked_at: new Date() }).where("kind", "=", "github_repository").execute();
  else f.noPatch();
  const submit = vi.fn(async () => ({ runId: "run_unexpected" }));
  f.worker.attach(submit);
  await f.worker.drain();
  const calls = f.transport.mock.calls.length;
  await f.worker.drain();
  expect(submit).not.toHaveBeenCalled();
  expect(f.transport).toHaveBeenCalledTimes(reason === "revoke" ? 0 : calls);
  expect((await sql`select state from slack_mention_summary_jobs`.execute(f.db)).rows).toEqual([{ state: "failed" }]);
});

it("withholds an answer that just restates the PR title and fails the same Bot task and canonical Run", async () => {
  const f = await fixture();
  const runtime = await summaryRuntime(f.db, f.worker, ownerId, "bot_review12345678", "The guide.md update looks fine.");
  close.push(runtime.close);
  expect(await f.worker.receiveRoutedSlack(f.event("review"))).toBe(true);
  await f.worker.drain();
  await vi.waitFor(async () => expect((await f.db.selectFrom("chat_runs").select("status").where("chat_id", "=", "chat_review").execute())[0]?.status).toBe("failed"), { timeout: 30_000 });
  expect(await f.db.selectFrom("bot_tasks").select("status").where("chat_id", "=", "chat_review").execute()).toEqual([{ status: "failed" }]);
  expect(await f.db.selectFrom("chat_messages").select("id").where("role", "=", "assistant").execute()).toEqual([]);
}, 60_000);

it.each(["summary", "review"] as const)("suppresses the in-flight %s result and source footer after grant revocation", async kind => {
  const f = await fixture();
  const chatId = "chat_" + kind;
  const runtime = await summaryRuntime(f.db, f.worker, ownerId, `bot_${kind}12345678`, "guide.md replaces before with after.");
  close.push(runtime.close);
  const revoked = vi.fn(async () => {
    await f.db.updateTable("bot_resource_grants").set({ revoked_at: new Date() })
      .where("chat_id", "=", chatId).where("kind", "=", kind === "review" ? "github_repository" : "slack_channel").execute();
  });
  f.verifySource.mockImplementation(async () => {
    if (runtime.modelRequests.length && !revoked.mock.calls.length) await revoked();
    return true;
  });
  expect(await f.worker.receiveRoutedSlack(f.event(kind))).toBe(true);
  await f.worker.drain();
  await vi.waitFor(async () => {
    expect((await f.db.selectFrom("chat_runs").select("status").where("chat_id", "=", chatId).execute())[0]?.status).toBe("failed");
  }, { timeout: 30_000 });
  expect(revoked).toHaveBeenCalledOnce();
  expect(runtime.modelRequests).toHaveLength(1);
  expect(f.transport).toHaveBeenCalledTimes(kind === "review" ? 4 : 0);
  expect(await f.db.selectFrom("chat_messages").select("id").where("role", "=", "assistant").execute()).toEqual([]);
}, 60_000);
