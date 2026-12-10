import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentThreadEventSchema } from "@matrix-os/contracts";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createCanonicalCodingChatProviderAdapter } from "../../packages/gateway/src/chat/coding-provider-adapter.js";
import { createGatewayChatEventStream } from "../../packages/gateway/src/chat/gateway-event-stream.js";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat.js";
import { createCodingAgentThreadStore } from "../../packages/gateway/src/coding-agents/thread-store.js";
import { createConversationStore } from "../../packages/gateway/src/conversations.js";
import { createPushTokenStore } from "../../packages/gateway/src/notifications/push-tokens.js";
import { createNotificationPreferenceRuntime } from "../../packages/gateway/src/notifications/runtime.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../packages/gateway/src/notifications/schema.js";
import { createReviewStore } from "../../packages/gateway/src/review-store.js";
import { initializeGatewayChannels } from "../../packages/gateway/src/startup/channels.js";
import type { OwnerDatabaseServices } from "../../packages/gateway/src/startup/owner-database.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { createRealCollaborationTestDatabase } from "./collaboration-test-support.js";

describe("standalone thread notification delivery", () => {
  const ownerId = "owner_thread_notifications";
  const principal = { userId: ownerId, source: "configured-container" as const };
  let now: number;
  let homePath: string;
  let cleanup: () => Promise<void>;
  let db: Kysely<NotificationDatabase>;
  let repository: ChatRepository;
  let threadStore: ReturnType<typeof createCodingAgentThreadStore>;
  let runtime: ReturnType<typeof createNotificationPreferenceRuntime>;
  let channels: ReturnType<typeof initializeGatewayChannels> | undefined;
  let fetchSpy: ReturnType<typeof vi.spyOn<typeof globalThis, "fetch">>;
  let services: OwnerDatabaseServices;
  let beforeProviderRequest: ((threadId: string) => Promise<void>) | undefined;

  beforeEach(async () => {
    const fixture = process.env.MATRIX_TEST_POSTGRES_URL ? await createRealCollaborationTestDatabase() : await createTestPGlite();
    repository = new ChatRepository(fixture.dialect);
    cleanup = "destroy" in fixture ? fixture.destroy : () => repository.kysely.destroy();
    await repository.bootstrap();
    db = repository.kysely as unknown as Kysely<NotificationDatabase>;
    await bootstrapNotificationDatabase(db);
    homePath = await mkdtemp(join(tmpdir(), "matrix-a9-runtime-"));
    now = Date.now() + 1000;
    vi.stubEnv("MATRIX_USER_ID", ownerId);
    vi.stubEnv("MATRIX_HANDLE", "thread-fixture");
    vi.stubEnv("MATRIX_NOTIFICATIONS_ROUTER", "on");
    vi.spyOn(Date, "now").mockImplementation(() => now);
    fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(JSON.stringify({ data: [{ status: "ok" }] })));
    runtime = createNotificationPreferenceRuntime({ homePath, env: process.env, reviewStore: createReviewStore({ homePath }) });
    await runtime.legacy.preferences.load(principal);
    beforeProviderRequest = undefined;
    threadStore = createCodingAgentThreadStore({ homePath, now: () => new Date(now),
      providers: ["codex", "pi", "opencode"].map(providerId => ({
        providerId, abortThread({ thread, nextEventId }) {
          return [{ type: "thread.completed" as const, threadId: thread.id, eventId: nextEventId(),
            occurredAt: new Date(now).toISOString(), outcome: "aborted" as const }];
        },
        async startThread({ thread, nextEventId, request }) {
          await beforeProviderRequest?.(thread.id);
          const base = { eventId: nextEventId(), threadId: thread.id, occurredAt: new Date(now).toISOString() };
          if (request.prompt === "wait for a turn") return [];
          if (request.prompt === "ask") return [AgentThreadEventSchema.parse({ ...base, type: "user_input.requested", request: {
            threadId: thread.id, requestId: "req_choice", title: "Test question", safeDescription: "Choose a test option", correlationId: "corr_choice",
            questions: [{ questionId: "choice", header: "Choice", question: "Which test option?", allowOther: true }],
          } })];
          return [AgentThreadEventSchema.parse({ ...base, type: "approval.requested", approval: {
            approvalId: "appr_fixture", threadId: thread.id, title: "Private approval", safeDescription: "Private details",
            risk: "low", actionKind: "command", allowedDecisions: ["approve", "decline"], correlationId: "corr_fixture",
          } })];
        },
      })),
    });
    channels = undefined;
  });

  async function start() {
    const tokens = createPushTokenStore(db);
    await tokens.register({ token: "test_device_token", platform: "ios", ownerId, seenAt: new Date(now), maxPerOwner: 16 });
    services = { kyselyInstance: db, chatRepository: repository } as unknown as OwnerDatabaseServices;
    channels = initializeGatewayChannels({ homePath, configPath: join(homePath, "system/config.json"),
      codingAgentThreadStore: threadStore, codingAgentNotificationPreferenceStore: runtime.legacy,
      notificationServices: services, pushTokens: tokens, conversations: createConversationStore(homePath),
      dispatcher: { dispatch: async () => { throw new Error("unused"); } } as never,
      finalizeWithSummary: async () => {}, logBestEffortFailure: vi.fn(), channelStt: async () => { throw new Error("unused"); },
    });
    await channels.ready;
    return services.notificationRouter!;
  }

  afterEach(async () => {
    if (channels) {
      await channels.closeChannels();
      await channels.channelManager.stop();
    }
    await threadStore?.shutdownTurns();
    if (homePath) await rm(homePath, { recursive: true, force: true });
    await cleanup?.();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function createThread(providerId: string, clientRequestId: string, prompt = "review") {
    return threadStore.createThread(principal, { providerId, clientRequestId, prompt });
  }

  it.each(["codex", "pi", "opencode"])("routes a standalone %s approval once at the deadline with a thread target", async providerId => {
    const router = await start();
    const created = await createThread(providerId, "req_standalone");
    await router.flush();
    now += 14_999;
    await router.tick();
    expect(fetchSpy).not.toHaveBeenCalled();
    now++;
    await router.tick();
    await router.reconcile();
    await router.tick();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)[0]).toMatchObject({
      title: "Matrix OS", body: "Your agent needs approval", channelId: "attention", interruptionLevel: "active",
      data: { v: 1, handle: "thread-fixture", target: { type: "thread", threadId: created.snapshot.thread.id } },
    });
    expect(JSON.stringify(fetchSpy.mock.calls)).not.toContain("Private");
  });

  it("recovers a post-cutoff approval whose commit missed the subscriber and never backfills a pre-cutoff request", async () => {
    now -= 3000;
    const old = await createThread("codex", "req_old");
    now += 3000;
    const pending = await createThread("codex", "req_post_cutoff");
    const router = await start();
    await router.reconcile();
    now += 15_000;
    await router.tick();
    await router.reconcile();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)[0];
    expect(payload.data.target).toEqual({ type: "thread", threadId: pending.snapshot.thread.id });
    expect(JSON.stringify(payload)).not.toContain(old.snapshot.thread.id);
  });

  it("uses the legacy fallback when disabled and never replays its pending approval when enabled again", async () => {
    vi.stubEnv("MATRIX_NOTIFICATIONS_ROUTER", "off");
    const router = await start();
    const created = await createThread("codex", "req_legacy_fallback");
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)[0].data).toMatchObject({
      category: "agent", threadId: created.snapshot.thread.id,
    });
    vi.stubEnv("MATRIX_NOTIFICATIONS_ROUTER", "on");
    now += 15_000;
    await router.reconcile();
    await router.tick();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    { kind: "approval", continuation: false }, { kind: "question", continuation: false },
    { kind: "approval", continuation: true },
  ] as const)("keeps one canonical $kind push across off/on (bound continuation: $continuation)", async ({ kind, continuation }) => {
    vi.stubEnv("MATRIX_NOTIFICATIONS_ROUTER", "off");
    const router = await start();
    const outbox = createGatewayChatEventStream({ repository, capture: vi.fn(), onChatEvent: router.onChatEvent });
    const owner = { type: "personal" as const, ownerId };
    const { snapshot } = createCanonicalChatFixture("accepted");
    const { id: chatId } = snapshot.chat;
    const run = snapshot.runs[0]!;
    const ids = { chatId, runId: run.id };
    await repository.create(owner, { id: chatId, clientRequestId: "req_canonical", title: "Private chat" });
    await repository.admitTurn(owner, { chatId, baseRevision: 0, message: snapshot.messages[0]!,
      turn: { ...snapshot.turns[0]!, status: "accepted" }, run });
    const timestamp = new Date(now).toISOString();
    await repository.markRunRunning(owner, { ...ids, startedAt: timestamp });

    const provider = createCanonicalCodingChatProviderAdapter({ providerId: "codex", threads: threadStore });
    const prompt = kind === "approval" ? "review" : "ask";
    const saveBinding = (state: unknown) => repository.updateAdapterState(owner, { ...ids, driverKind: run.driverKind,
      instanceId: run.instanceId, schemaVersion: provider.stateSchemaVersion, state });
    if (continuation) {
      beforeProviderRequest = threadId => saveBinding(provider.serializeState({ conversationId: threadId, runId: run.id }));
    }
    const events = provider.start({ owner, ...ids, turnId: run.turnId, prompt, parts: [{ type: "text", text: prompt }],
      selection: run.selection, permissionMode: "supervised", interactionMode: "default",
      ...(continuation ? { continuationId: "run_async_fixture" } : {}),
      signal: AbortSignal.timeout(10_000) })[Symbol.asyncIterator]();
    try {
      const bound = (await events.next()).value;
      if (bound?.type !== "state.updated") throw new Error("Missing actual provider binding");
      expect(await repository.kysely.selectFrom("chat_run_adapter_state").select("run_id")
        .where("run_id", "=", run.id).execute()).toEqual(continuation ? [{ run_id: run.id }] : []);
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
      expect(JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)[0]).toMatchObject({
        body: kind === "approval" ? "Agent needs approval." : "Agent needs input.",
        data: { category: "agent", threadId: provider.parseState(bound.state).conversationId },
      });
      expect(JSON.stringify(fetchSpy.mock.calls)).not.toContain("Private");
      await saveBinding(bound.state);
      const request = (await events.next()).value;
      if (request?.type !== "approval.requested" && request?.type !== "input.requested") throw new Error("Missing projected request");
      await repository.appendRunActivities(owner, chatId, run.id, [{ ...request, ...ids,
        id: "activity_canonical_pending", occurredAt: timestamp }]);
      vi.stubEnv("MATRIX_NOTIFICATIONS_ROUTER", "on");
      now += 15_000;
      await router.reconcile();
      await router.tick();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(await db.selectFrom("notification_events").select(["source", "kind", "state", "run_id", "chat_id"]).execute())
        .toEqual([{ source: "canonical_chat", kind, state: "suppressed", run_id: run.id, chat_id: chatId }]);
    } finally {
      outbox.shutdown();
      await events.return?.();
    }
  });

  it.each([false, true])("resolves a matching approval with prior Expo delivery %s", async delivered => {
    const router = await start();
    const created = await createThread("codex", "req_answered");
    await router.flush();
    if (delivered) { now += 15_000; await router.tick(); }
    await threadStore.submitApproval(principal, created.snapshot.thread.id, "appr_fixture", {
      decision: "approve", clientRequestId: "req_answer",
    });
    await router.flush();
    now += 15_000;
    await router.tick();
    expect(await db.selectFrom("notification_events").select("state").execute()).toEqual([{ state: "resolved" }]);
    expect(fetchSpy).toHaveBeenCalledTimes(delivered ? 2 : 0);
    if (delivered) {
      const approval = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)[0];
      expect(JSON.parse(fetchSpy.mock.calls[1][1]?.body as string)[0]).toMatchObject({ contentAvailable: true,
        data: { v: 1, type: "dismiss", handle: "thread-fixture", notificationIds: [approval.data.notificationId], badge: 0 } });
    }
  });

  it("resolves the old request without cancelling a new request concurrently journaled by recovery", async () => {
    const router = await start();
    const { snapshot: { thread } } = await createThread("codex", "req_old_to_resolve");
    await router.flush();
    const originalHistory = threadStore.notificationHistory.bind(threadStore);
    let captured = false;
    let release!: () => void;
    const resume = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(threadStore, "notificationHistory").mockImplementation(async (owner, query) => {
      const records = await originalHistory(owner, query);
      if ("threadId" in query && !captured) {
        captured = true;
        await resume;
      }
      return records;
    });
    try {
      await threadStore.submitApproval(principal, thread.id, "appr_fixture", { decision: "approve", clientRequestId: "req_first_answer" });
      await vi.waitFor(() => expect(captured).toBe(true));
      await threadStore.ingestProviderEvents(principal, thread.id, { events: [AgentThreadEventSchema.parse({
        type: "approval.requested", eventId: "evt_second_approval", threadId: thread.id, occurredAt: new Date(now).toISOString(),
        approval: { approvalId: "appr_second", threadId: thread.id, title: "Test second approval", safeDescription: "Review next step",
          risk: "low", actionKind: "command", allowedDecisions: ["approve"], correlationId: "corr_second" },
      })] });
      await router.reconcile();
      expect(await db.selectFrom("notification_events").select("state").where("source_ref", "=", "evt_second_approval").execute())
        .toEqual([{ state: "open" }]);
    } finally {
      release();
      await router.flush();
    }
    const rows = await db.selectFrom("notification_events").select(["id", "source_ref", "state"]).execute();
    const second = rows.find(row => row.source_ref === "evt_second_approval");
    expect(second?.state).toBe("open");
    expect(rows.find(row => row !== second)?.state).toBe("resolved");
    now += 15_000;
    await router.tick();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)[0].data.notificationId).toBe(second?.id);
  });

  it.each([true, false])("applies the owner's question switch, preview, sound and Time Sensitive settings (%s)", async question => {
    const preferences = await runtime.legacy.preferences.load(principal);
    await runtime.legacy.preferences.save(principal, { ...preferences, events: { ...preferences.events, question },
      content: { showPreview: true, timeSensitive: true, sound: false } });
    const router = await start();
    await createThread("pi", "req_question", "ask");
    await router.flush();
    now += 15_000;
    await router.tick();
    expect(fetchSpy).toHaveBeenCalledTimes(question ? 1 : 0);
    if (question) {
      expect(JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)[0]).toMatchObject({
        body: "Test question", sound: null, channelId: "attention", interruptionLevel: "time-sensitive",
      });
    }
  });

  it.each([false, true])("coalesces a Terminal-bound failure with temporary preference outage set to %s", async unavailable => {
    const router = await start();
    const { snapshot: { thread } } = await threadStore.createThread(principal, {
      providerId: "opencode", clientRequestId: "req_terminal", prompt: "wait for a turn",
      terminalRef: { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` },
    });
    now += 12_000;
    const preferencePath = join(homePath, "system/notifications.json");
    const savedPreferences = await readFile(preferencePath);
    if (unavailable) await writeFile(preferencePath, "{");
    const base = { threadId: thread.id, occurredAt: new Date(now).toISOString() };
    await threadStore.ingestProviderEvents(principal, thread.id, { events: [AgentThreadEventSchema.parse({
      ...base, type: "thread.error", eventId: "evt_terminal_error",
      error: { code: "provider_run_failed", safeMessage: "Private provider error", retryable: true, recoveryActions: ["retry"] },
    })] });
    await router.flush();
    if (unavailable) {
      await router.tick();
      expect(await db.selectFrom("notification_events").select(["state", "push_attempts"]).execute())
        .toEqual([{ state: "open", push_attempts: 0 }]);
      await writeFile(preferencePath, savedPreferences);
    }
    await threadStore.ingestProviderEvents(principal, thread.id, { events: [AgentThreadEventSchema.parse({
      ...base, type: "thread.completed", eventId: "evt_terminal_failure", outcome: "failed",
    })] });
    await router.flush();
    now += 59_999;
    await router.tick();
    expect(fetchSpy).not.toHaveBeenCalled();
    now++;
    await router.tick();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)[0]).toMatchObject({
      body: "Your agent couldn't finish a run", channelId: "replies",
      data: { target: { type: "thread", threadId: thread.id } },
    });
  });

  it("uses the durable start of a long streamed thread after older events have been pruned", async () => {
    const router = await start();
    const { snapshot: { thread } } = await createThread("codex", "req_long_thread", "wait for a turn");
    now += 12_000;
    for (let batch = 0; batch < 5; batch++) {
      await threadStore.ingestProviderEvents(principal, thread.id, { events: Array.from({ length: 100 }, (_, index) =>
        AgentThreadEventSchema.parse({ threadId: thread.id, eventId: `evt_delta_${batch}_${index}`,
          occurredAt: new Date(now).toISOString(), type: "assistant.text.delta", messageId: "msg_long", delta: "a" })) });
    }
    const [history] = await threadStore.notificationHistory(principal, { threadId: thread.id });
    expect(history?.events).toHaveLength(500);
    expect(history?.events.some(event => event.type === "thread.created")).toBe(false);
    await threadStore.ingestProviderEvents(principal, thread.id, { events: [AgentThreadEventSchema.parse({
      threadId: thread.id, eventId: "evt_long_thread_done", occurredAt: new Date(now).toISOString(),
      type: "thread.completed", outcome: "completed",
    })] });
    await router.flush();
    now += 60_000;
    await router.tick();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)[0]).toMatchObject({
      body: "Your agent finished a reply", data: { target: { type: "thread", threadId: thread.id } },
    });
  });
});
