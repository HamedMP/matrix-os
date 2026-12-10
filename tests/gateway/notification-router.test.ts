import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely } from "kysely";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createGatewayChatEventStream } from "../../packages/gateway/src/chat/gateway-event-stream.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../packages/gateway/src/notifications/schema.js";
import { createNotificationRouter } from "../../packages/gateway/src/notifications/router.js";
import { NotificationPresenceRegistry } from "../../packages/gateway/src/notifications/presence-registry.js";
import { DEFAULT_NOTIFICATION_PREFERENCES, NotificationClientFrameSchema, NotificationServerFrameSchema } from "@matrix-os/contracts";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { createRealCollaborationTestDatabase } from "./collaboration-test-support.js";
import { createPushDeliveryReceipts } from "../../packages/gateway/src/notifications/delivery-receipts.js";
import { createNotificationEventStatus } from "../../packages/gateway/src/notifications/event-status.js";
import { createNotificationRepository } from "../../packages/gateway/src/notifications/repository.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentThreadEventSchema } from "@matrix-os/contracts";
import { createCodingAgentThreadStore } from "../../packages/gateway/src/coding-agents/thread-store.js";
import { createNotificationPreferenceRuntime } from "../../packages/gateway/src/notifications/runtime.js";
import { createReviewStore } from "../../packages/gateway/src/review-store.js";
import { createPushTokenStore } from "../../packages/gateway/src/notifications/push-tokens.js";
import { initializeGatewayChannels } from "../../packages/gateway/src/startup/channels.js";
import type { OwnerDatabaseServices } from "../../packages/gateway/src/startup/owner-database.js";
import { createConversationStore } from "../../packages/gateway/src/conversations.js";
import { bootstrapBotDatabase, type OwnerBotDatabase } from "../../packages/gateway/src/bots/database.js";
import { createBotTasksRepository } from "../../packages/gateway/src/bots/repositories/tasks.js";
import { createBotInteractionsRepository } from "../../packages/gateway/src/bots/repositories/interactions.js";
import { toOutbox } from "../../packages/gateway/src/chat/records.js";
import { NotificationDeferredError, type NotificationTransport } from "../../packages/gateway/src/notifications/copy.js";

describe("canonical attention delivery", () => {
  let repository: ChatRepository;
  let db: Kysely<NotificationDatabase>;
  let router: ReturnType<typeof createNotificationRouter>;
  let stream: ReturnType<typeof createGatewayChatEventStream>;
  let now: number;
  let cleanup: () => Promise<void>;
  const owner = { type: "personal" as const, ownerId: "owner_notifications" };
  const send = vi.fn().mockResolvedValue(undefined);
  const preferences = vi.fn().mockResolvedValue(DEFAULT_NOTIFICATION_PREFERENCES);

  beforeEach(async () => {
    if (process.env.MATRIX_TEST_POSTGRES_URL) {
      const fixture = await createRealCollaborationTestDatabase();
      repository = new ChatRepository(fixture.dialect);
      cleanup = fixture.destroy;
    } else {
      const instance = await createTestPGlite();
      repository = new ChatRepository(instance.dialect);
      cleanup = () => repository.kysely.destroy();
    }
    await repository.bootstrap();
    db = repository.kysely as unknown as Kysely<NotificationDatabase>;
    await bootstrapNotificationDatabase(db);
    now = Date.now() + 1000;
    send.mockReset().mockResolvedValue(undefined); preferences.mockReset().mockResolvedValue(DEFAULT_NOTIFICATION_PREFERENCES);
    router = createNotificationRouter({ db, ownerId: owner.ownerId, preferences, transport: { send }, now: () => now });
    stream = createGatewayChatEventStream({ repository, capture: vi.fn(), onChatEvent: router.onChatEvent });
  });
  afterEach(async () => { stream?.shutdown(); await router?.close(); await cleanup?.(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  async function startRun(requestOwner = owner, state: "running" | "accepted" = "running") {
    const { snapshot } = createCanonicalChatFixture(state);
    const chatId = snapshot.chat.id;
    await repository.create(requestOwner, { id: chatId, clientRequestId: `req_notification_${state}`, title: "Private chat title" });
    const { startedAt: _startedAt, ...run } = snapshot.runs[0]!;
    await repository.admitTurn(requestOwner, { chatId, baseRevision: 0, message: snapshot.messages[0]!,
      turn: { ...snapshot.turns[0]!, status: "accepted" }, run: { ...run, status: "accepted" } });
    const ids = { chatId, runId: run.id };
    await repository.markRunRunning(requestOwner, { ...ids, startedAt: new Date(now).toISOString() });
    return { ids, turnId: snapshot.turns[0]!.id };
  }

  async function request(type: "approval" | "question" = "approval", requestOwner = owner) {
    const { ids } = await startRun(requestOwner);
    const { chatId, runId } = ids;
    await repository.appendRunActivities(requestOwner, chatId, runId, [{ ...ids, id: "activity_attention", occurredAt: new Date(now).toISOString(),
      ...(type === "approval" ? { type: "approval.requested" as const, approvalId: "approval_attention", title: "Private approval",
        risk: "low" as const, allowedDecisions: ["approve" as const, "decline" as const] }
        : { type: "input.requested" as const, requestId: "input_attention", title: "Private question",
          questions: [{ questionId: "q_one", header: "Choice", question: "Which?", multiSelect: false, allowOther: true }] }),
    }]);
    return ids;
  }

  async function completeReply(elapsed = 12_000) {
    const { ids, turnId } = await startRun();
    now += elapsed;
    await repository.finishRun(owner, { ...ids, outcome: "completed", completedAt: new Date(now).toISOString(),
      output: { id: "msg_private_reply", ...ids, turnId, role: "assistant", seq: 2, state: "committed",
        createdAt: new Date(now).toISOString(), parts: [{ type: "text", text: "**Private reply text**" }] },
    });
    await router.flush();
    return ids;
  }

  function attachElectron(onFrame: (frame: ReturnType<typeof NotificationServerFrameSchema.parse>, sendFrame: (input: unknown) => void) => void) {
    const presence = new NotificationPresenceRegistry(owner.ownerId, () => now, vi.fn());
    const connect = (deviceId: string, handler = onFrame) => {
      const connection = presence.accept({ send(text) { handler(NotificationServerFrameSchema.parse(JSON.parse(text)), sendFrame); }, close() {} })!;
      function sendFrame(input: unknown) {
        const frame = NotificationClientFrameSchema.parse(input);
        if (frame.type === "hello") {
          presence.beginHello(connection, frame.deviceId);
          presence.activate(connection, { deviceId: frame.deviceId, surface: frame.surface, permission: frame.permission,
            enabled: true, label: "Desktop", appVersion: frame.appVersion, lastSeenAt: new Date(now).toISOString() });
        } else presence.receive(connection, frame);
      }
      sendFrame({ type: "hello", surface: "electron", permission: "granted", appVersion: "1", deviceId });
      report(sendFrame);
      return sendFrame;
    };
    function report(sendFrame: (payload: unknown) => void, overrides = {}) {
      sendFrame({ type: "presence", attended: true, idleMs: 2000, visible: true, focused: false,
        viewingChatId: null, runActiveInView: false, ...overrides });
    }
    return { presence, report, connect };
  }
  async function withPresence(presence: NotificationPresenceRegistry, transport: NotificationTransport = { send }) {
    await router.close();
    router = createNotificationRouter({ db, ownerId: owner.ownerId, preferences, transport, now: () => now, presence });
    stream.shutdown();
    stream = createGatewayChatEventStream({ repository, capture: vi.fn(), onChatEvent: router.onChatEvent });
  }

  it("counts a test notification only when the selected socket acknowledges the display", async () => {
    const { presence, connect } = attachElectron(() => undefined);
    const first = "notification_test_target";
    const second = "notification_test_other";
    const received = vi.fn<(id: string) => void>();
    try {
      await withPresence(presence);
      const target = connect(first, (frame) => { if (frame.type === "test") received(frame.id); });
      const other = connect(second);
      const result = router.testBanner(first);
      expect(received).toHaveBeenCalledOnce();
      const id = received.mock.lastCall![0];
      other({ type: "ack", id, outcome: "displayed" });
      target({ type: "ack", id, outcome: "unavailable" });
      await expect(result).resolves.toEqual({ delivered: false, channel: null });
      const receivedAgain = router.testBanner(first);
      target({ type: "ack", id: received.mock.lastCall![0], outcome: "displayed" });
      await expect(receivedAgain).resolves.toEqual({ delivered: true, channel: "electron" });
      expect(await db.selectFrom("notification_events").select("id").execute()).toEqual([]);
      expect(send).not.toHaveBeenCalled();
    } finally { presence.close(); }
  });

  it("offers a committed reply to the attended computer before its phone deadline", async () => {
    const show = vi.fn();
    const { presence, connect } = attachElectron((frame, sendFrame) => {
      if (frame.type !== "show") return;
      show(frame.notification);
      sendFrame({ type: "ack", id: frame.notification.id, outcome: "displayed" });
    });
    try {
      await withPresence(presence);
      const deviceId = "notification_desktop_test";
      connect(deviceId);
      const { chatId } = await completeReply();
      await router.tick();
      expect(show).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ target: { type: "chat", chatId }, body: "Your agent finished a reply" }));
      expect(await db.selectFrom("notification_attempts").select(["channel", "device_id", "outcome"]).execute())
        .toEqual([{ channel: "electron", device_id: deviceId, outcome: "displayed" }]);
      now += 60_000;
      await router.tick();
      expect(send).not.toHaveBeenCalled();
    } finally { presence.close(); }
  });

  it.each(["opens", "watches", "ignores"])("escalates an approval only when the owner %s the banner", async action => {
    const frames: string[] = [];
    let id: string | undefined;
    const { presence, connect, report } = attachElectron((frame, sendFrame) => {
      frames.push(frame.type);
      if (frame.type === "show") {
        id = frame.notification.id;
        sendFrame({ type: "ack", id, outcome: "displayed" });
      }
    });
    try {
      await withPresence(presence);
      const client = connect("notification_desktop_test");
      const { chatId } = await request();
      await router.flush();
      await router.tick();
      const event = await db.selectFrom("notification_events").selectAll().executeTakeFirstOrThrow();
      expect(event.state).toBe("open");
      expect(event.delivered_device).toBe("notification_desktop_test");
      expect(event.phone_send_after?.getTime()).toBe(now + 120_000);
      connect("notification_alternate_test");
      await router.tick();
      expect(frames.filter(type => type === "show")).toHaveLength(1);
      now += 119_999;
      await router.tick();
      expect(send).not.toHaveBeenCalled();
      if (action === "opens") client({ type: "clicked", id });
      if (action === "watches") report(client, { focused: true, viewingChatId: chatId });
      if (action !== "ignores") await vi.waitFor(() => expect(frames).toContain("resolve"));
      now++;
      await router.tick();
      expect(send).toHaveBeenCalledTimes(action === "ignores" ? 1 : 0);
      expect(frames.filter(type => type === "show")).toHaveLength(1);
    } finally { presence.close(); }
  });

  it.each(["pending", "answered", "phone disabled"] as const)("retains a displayed approval across rollback when %s", async outcome => {
    const deviceId = "notification_desktop_test";
    const { presence, connect } = attachElectron((frame, sendFrame) => {
      if (frame.type === "show") sendFrame({ type: "ack", id: frame.notification.id, outcome: "displayed" });
    });
    try {
      if (outcome === "phone disabled") preferences.mockResolvedValue({
        ...DEFAULT_NOTIFICATION_PREFERENCES, phone: { ...DEFAULT_NOTIFICATION_PREFERENCES.phone, mode: "never" },
      });
      await withPresence(presence);
      connect(deviceId);
      const ids = await request();
      await router.flush();
      await router.tick();
      const scheduled = now + 120_000;
      const event = await db.selectFrom("notification_events").select(["id", "phone_send_after", "delivered_device"]).executeTakeFirstOrThrow();
      expect(event.delivered_device).toBe(deviceId);
      expect(event.phone_send_after).toEqual(outcome === "phone disabled" ? null : new Date(scheduled));

      await router.close();
      stream.shutdown();
      // The phone-only runner uses the same open/deadline contract as a gateway before computer delivery.
      router = createNotificationRouter({ db, ownerId: owner.ownerId, preferences, transport: { send }, now: () => now });
      stream = createGatewayChatEventStream({ repository, capture: vi.fn(), onChatEvent: router.onChatEvent });
      now = scheduled - 1;
      await router.tick();
      expect(send).not.toHaveBeenCalled();
      if (outcome !== "pending") {
        await repository.appendRunActivities(owner, ids.chatId, ids.runId, [{ ...ids, id: "activity_answered_after_rollback",
          type: "approval.resolved", approvalId: "approval_attention", decision: "approve", occurredAt: new Date(now).toISOString() }]);
        await router.flush();
      }
      now = scheduled;
      await router.tick();
      await router.tick();
      if (outcome === "pending") expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: event.id }), expect.any(Function));
      else expect(send).not.toHaveBeenCalled();
      const settled = await db.selectFrom("notification_events").select("state").executeTakeFirstOrThrow();
      expect(settled.state).toBe(outcome === "pending" ? "pushed" : "resolved");
      const attempts = await db.selectFrom("notification_attempts").select(["channel", "outcome"])
        .where("event_id", "=", event.id).orderBy("created_at").execute();
      expect(attempts).toEqual([{ channel: "electron", outcome: "displayed" },
        ...(outcome === "pending" ? [{ channel: "expo_push", outcome: "sent" }] : [])]);
    } finally { presence.close(); }
  });

  it("recovers existing displayed events when upgrading the owner database", async () => {
    await request();
    await router.flush();
    await db.deleteFrom("notification_schema_migrations").where("version", "=", 10).execute();
    const deviceId = "notification_desktop_test";
    const deadline = new Date(now + 120_000);
    await db.updateTable("notification_events").set({ state: "delivered", evaluated_at: new Date(now),
      delivered_device: deviceId, phone_send_after: deadline }).execute();
    expect(await bootstrapNotificationDatabase(db)).toEqual({ applied: [10] });
    expect(await bootstrapNotificationDatabase(db)).toEqual({ applied: [] });
    expect(await db.selectFrom("notification_events").select(["state", "delivered_device", "phone_send_after"]).execute())
      .toEqual([{ state: "open", delivered_device: deviceId, phone_send_after: deadline }]);
  });

  it("does not show an approval resolved while the durable banner reservation is pending", async () => {
    const { promise: reserved, resolve: recordReservation } = Promise.withResolvers<void>();
    const { promise: proceed, resolve: resumeDelivery } = Promise.withResolvers<void>();
    const frames: Array<"show" | "resolve"> = [];
    const { presence, connect } = attachElectron((frame, sendFrame) => {
      if (frame.type === "resolve") frames.push("resolve");
      if (frame.type === "show") {
        frames.push("show");
        sendFrame({ type: "ack", id: frame.notification.id, outcome: "displayed" });
      }
    });
    let ticking: Promise<void> | undefined;
    try {
      await withPresence(presence);
      connect("notification_desktop_test");
      const ids = await request();
      await router.flush();

      const transaction = db.transaction.bind(db);
      vi.spyOn(db, "transaction").mockImplementation(() => {
        const builder = transaction();
        const execute = builder.execute.bind(builder);
        vi.spyOn(builder, "execute").mockImplementation(async work => {
          const result = await execute(work);
          // The banner reservation returns true after its attempt is committed.
          // Pause the caller, leaving the connection free to commit the answer.
          if (result === true) {
            recordReservation();
            await proceed;
          }
          return result;
        });
        return builder;
      });
      ticking = router.tick();
      await reserved;
      expect(await db.selectFrom("notification_attempts").select("channel").execute()).toEqual([{ channel: "electron" }]);
      await repository.appendRunActivities(owner, ids.chatId, ids.runId, [{ ...ids, id: "activity_answered_while_reserving",
        type: "approval.resolved", approvalId: "approval_attention", decision: "approve", occurredAt: new Date(now).toISOString() }]);
      await router.flush();
      expect(frames).toEqual(["resolve"]);

      resumeDelivery();
      await ticking;
      expect(frames).toEqual(["resolve"]);
      expect(await db.selectFrom("notification_events").select("state").execute()).toEqual([{ state: "resolved" }]);
      expect(send).not.toHaveBeenCalled();
    } finally {
      resumeDelivery();
      presence.close();
      await ticking;
    }
  });

  it("dismisses a phone approval already delivered when the owner opens its chat on the computer", async () => {
    const resolved = vi.fn();
    const dismiss = vi.fn().mockResolvedValue([]);
    const receipts = createPushDeliveryReceipts(db);
    const tokenHash = "a".repeat(64);
    const { presence, connect, report } = attachElectron(frame => {
      if (frame.type === "resolve") resolved(frame.ids);
    });
    try {
      await withPresence(presence, { dismiss, async send(notification, canSend) {
        if (!await canSend()) return false;
        await receipts.remember(notification.id, owner.ownerId, [tokenHash]);
      } });
      const { chatId } = await request();
      await router.flush();
      now += 15_000;
      await router.tick();
      const event = await db.selectFrom("notification_events").select(["id", "state"]).executeTakeFirstOrThrow();
      expect(event.state).toBe("pushed");
      expect(await receipts.delivered(event.id, owner.ownerId)).toEqual([tokenHash]);
      expect(dismiss).not.toHaveBeenCalled();

      const client = connect("notification_desktop_test");
      report(client, { focused: true, viewingChatId: chatId });
      await vi.waitFor(() => expect(resolved).toHaveBeenCalledExactlyOnceWith([event.id]));
      expect(await db.selectFrom("notification_events").select(["state", "resolved_at", "phone_send_after"]).where("id", "=", event.id).executeTakeFirstOrThrow())
        .toEqual({ state: "resolved", resolved_at: new Date(now), phone_send_after: null });
      expect((await createNotificationEventStatus(db, owner.ownerId).listOpen(now, 10)).notifications).toEqual([]);
      await router.tick();
      await router.tick();
      expect(dismiss).toHaveBeenCalledExactlyOnceWith([{ tokenHash, notificationId: event.id }]);
    } finally { presence.close(); }
  });

  it("resolves a shown approval when the owner opens its chat during the scheduled recheck", async () => {
    const { promise: reading, resolve: startRead } = Promise.withResolvers<void>();
    const { promise: release, resolve: releaseRead } = Promise.withResolvers<void>();
    const { presence, connect, report } = attachElectron((frame, sendFrame) => {
      if (frame.type === "show") sendFrame({ type: "ack", id: frame.notification.id, outcome: "displayed" });
    });
    try {
      await withPresence(presence);
      const client = connect("notification_desktop_test");
      const { chatId } = await request();
      await router.flush();
      await router.tick();
      expect(await db.selectFrom("notification_events").select(["state", "delivered_device"]).executeTakeFirstOrThrow())
        .toEqual({ state: "open", delivered_device: "notification_desktop_test" });

      now += 120_000;
      preferences.mockImplementationOnce(async () => {
        startRead();
        await release;
        return DEFAULT_NOTIFICATION_PREFERENCES;
      });
      const checking = router.tick();
      await reading;
      report(client, { focused: true, viewingChatId: chatId });
      releaseRead();
      await checking;
      expect(await db.selectFrom("notification_events").select(["state", "resolved_at", "phone_send_after"]).executeTakeFirstOrThrow())
        .toEqual({ state: "resolved", resolved_at: new Date(now), phone_send_after: null });
      expect(send).not.toHaveBeenCalled();
    } finally { releaseRead(); presence.close(); }
  });

  it("routes a watched chat inline and skips the grace only when fresh presence says away", async () => {
    const show = vi.fn();
    const { presence, connect, report } = attachElectron(frame => { if (frame.type === "show") show(); });
    try {
      await withPresence(presence);
      const client = connect("notification_desktop_test");
      const { chatId } = await request("approval");
      report(client, { focused: true, viewingChatId: chatId });
      await router.flush();
      await router.tick();
      expect(await db.selectFrom("notification_events").select("state").execute()).toEqual([{ state: "inline" }]);
      expect(show).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    } finally { presence.close(); }
  });

  it("pushes approval immediately when the only fresh desktop is away", async () => {
    const { presence, connect, report } = attachElectron(() => undefined);
    try {
      await withPresence(presence);
      const client = connect("notification_desktop_test");
      report(client, { attended: false, locked: true });
      await request("approval");
      await router.flush();
      await router.tick();
      expect(send).toHaveBeenCalledOnce();
    } finally { presence.close(); }
  });

  it("spends at most two durable device attempts and falls through on a missing ACK", async () => {
    const shows: string[] = [];
    const { presence, connect, report } = attachElectron(() => undefined);
    try {
      await withPresence(presence);
      const silent = connect("notification_desktop_test1", frame => { if (frame.type === "show") shows.push("silent"); });
      const unavailable = connect("notification_desktop_test2", (frame, sendFrame) => {
        if (frame.type !== "show") return;
        shows.push("unavailable");
        sendFrame({ type: "ack", id: frame.notification.id, outcome: "unavailable" });
      });
      connect("notification_desktop_test3", frame => { if (frame.type === "show") shows.push("unexpected"); });
      await request();
      await router.flush();
      now += 15_000;
      report(silent, { idleMs: 0 });
      report(unavailable, { idleMs: 1 });
      await router.tick();
      expect(shows).toEqual(["silent", "unavailable"]);
      expect(await db.selectFrom("notification_attempts").select("outcome").orderBy("outcome").execute())
        .toEqual([{ outcome: "sent" }, { outcome: "timeout" }, { outcome: "unavailable" }]);
      await withPresence(presence);
      await router.tick();
      expect(shows).toEqual(["silent", "unavailable"]);
      expect(send).toHaveBeenCalledOnce();
    } finally { presence.close(); }
  }, 15_000);

  it("sends one private reply after the durable wait, even with a restart and repeated committed event", async () => {
    const ids = await completeReply();
    const committed = await repository.kysely.selectFrom("chat_outbox").selectAll()
      .where("event_type", "=", "run.completed").executeTakeFirstOrThrow();
    expect(await db.selectFrom("notification_events").select(["kind", "state"]).execute())
      .toEqual([{ kind: "reply_finished", state: "open" }]);
    now += 59_999;
    await router.tick();
    expect(send).not.toHaveBeenCalled();
    await router.close();
    router = createNotificationRouter({ db, ownerId: owner.ownerId, preferences, transport: { send }, now: () => now });
    now++;
    await router.tick();
    router.onChatEvent({ owner, event: toOutbox(committed) });
    await router.flush();
    await router.tick();
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      kind: "reply_finished", title: "Matrix OS", body: "Your agent finished a reply",
      target: { type: "chat", chatId: ids.chatId }, timeSensitive: false,
    }), expect.any(Function));
    expect(JSON.stringify(send.mock.calls)).not.toContain("Private");
  });

  it("recovers the shared read cursor if the router missed its committed update", async () => {
    const { chatId } = await completeReply();
    stream.shutdown();
    await repository.updateReadState(owner, chatId, { type: "mark_read", throughSeq: 2, baseVersion: 0 });
    now += 60_000;
    await router.tick();
    expect(send).not.toHaveBeenCalled();
    expect(await db.selectFrom("notification_events").select("state").execute()).toEqual([{ state: "resolved" }]);
  });

  it("persists a queued reply through a temporary preferences failure without spending a push attempt", async () => {
    preferences.mockRejectedValue(new Error("storage temporarily unavailable"));
    await expect(completeReply()).resolves.toMatchObject({ runId: expect.any(String) });
    now += 60_000;
    await router.tick();
    expect(await db.selectFrom("notification_events").select(["state", "push_attempts"]).execute())
      .toEqual([{ state: "open", push_attempts: 0 }]);
    expect(await db.selectFrom("notification_attempts").select("id").execute()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    preferences.mockResolvedValue(DEFAULT_NOTIFICATION_PREFERENCES);
    now += 30_000;
    await router.tick();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("never backfills a terminal reply if the gateway stopped before the event was queued", async () => {
    stream.shutdown();
    await completeReply();
    await router.reconcile();
    now += 60_000;
    await router.tick();
    expect(send).not.toHaveBeenCalled();
    expect(await db.selectFrom("notification_events").select("id").execute()).toEqual([]);
  });

  it.each([1, 2])("uses the exact assistant sequence when a surface reads through %i", async throughSeq => {
    const { chatId } = await completeReply();
    const changed = await repository.updateReadState(owner, chatId, { type: "mark_read", throughSeq, baseVersion: 0 });
    expect(changed.readState?.readThroughSeq).toBe(throughSeq);
    // Manual unread affects navigation, but does not regress the shared cursor or recreate an alert.
    await repository.updateReadState(owner, chatId, { type: "mark_unread" });
    await router.flush();
    expect(await db.selectFrom("notification_events").select("state").execute()).toEqual([
      { state: throughSeq === 2 ? "resolved" : "open" },
    ]);
    now += 60_000;
    await router.tick();
    expect(send).toHaveBeenCalledTimes(throughSeq === 2 ? 0 : 1);
  });

  it.each(["fast", "muted", "kind_disabled", "phone_disabled"])("suppresses a %s reply", async reason => {
    if (reason === "kind_disabled" || reason === "phone_disabled") {
      preferences.mockResolvedValue({ ...DEFAULT_NOTIFICATION_PREFERENCES,
        events: { ...DEFAULT_NOTIFICATION_PREFERENCES.events, replyFinished: reason !== "kind_disabled" },
        phone: { ...DEFAULT_NOTIFICATION_PREFERENCES.phone, mode: reason === "phone_disabled" ? "never" : "when_away" },
      });
    }
    const { chatId } = await completeReply(reason === "fast" ? 9_999 : 12_000);
    if (reason === "muted") {
      await repository.kysely.updateTable("chat_user_state").set({ muted: true }).where("chat_id", "=", chatId)
        .where("principal_id", "=", owner.ownerId).execute();
    }
    now += 60_000;
    await router.tick();
    expect(send).not.toHaveBeenCalled();
  });

  it("uses configured delay and opt-in committed reply previews without promoting replies to Time Sensitive", async () => {
    preferences.mockResolvedValue({ ...DEFAULT_NOTIFICATION_PREFERENCES,
      phone: { ...DEFAULT_NOTIFICATION_PREFERENCES.phone, replyDelaySeconds: 30 },
      content: { showPreview: true, sound: false, timeSensitive: true },
    });
    await completeReply();
    now += 29_999;
    await router.tick();
    expect(send).not.toHaveBeenCalled();
    now++;
    await router.tick();
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      body: "Private reply text", sound: false, timeSensitive: false,
    }), expect.any(Function));
  });

  it.each(["failed", "aborted"] as const)("resolves request alerts when a run %s and sends only an eligible failure", async outcome => {
    const ids = await request();
    await router.flush();
    const capture = vi.fn();
    stream.shutdown();
    stream = createGatewayChatEventStream({ repository, capture, onChatEvent: router.onChatEvent });
    now += 500;
    await repository.finishRun(owner, { ...ids, outcome, completedAt: new Date(now).toISOString() });
    await router.flush();
    const records = await db.selectFrom("notification_events").select(["kind", "state"]).orderBy("kind").execute();
    expect(records).toEqual(outcome === "failed" ? [{ kind: "approval", state: "resolved" }, { kind: "run_failed", state: "open" }]
      : [{ kind: "approval", state: "resolved" }]);
    now += 59_999;
    await router.tick();
    expect(send).not.toHaveBeenCalled();
    now++;
    await router.tick();
    expect(send).toHaveBeenCalledTimes(outcome === "failed" ? 1 : 0);
    if (outcome === "failed") {
      expect(send.mock.calls[0]?.[0]).toMatchObject({ kind: "run_failed", body: "Your agent couldn't finish a run" });
      expect(capture).toHaveBeenCalledWith("matrix_agent_run_failed", expect.objectContaining({
        properties: expect.objectContaining({ run_id: ids.runId }),
      }));
    }
  });

  it("records a read committed during transport and keeps the resolution after the send settles", async () => {
    const { chatId } = await completeReply();
    now += 60_000;
    let release!: () => void;
    send.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const tick = router.tick();
    try {
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await repository.updateReadState(owner, chatId, { type: "mark_read", throughSeq: 2, baseVersion: 0 });
      await router.flush();
      expect(await db.selectFrom("notification_events").select("state").execute()).toEqual([{ state: "resolved" }]);
    } finally {
      release?.();
      await tick;
    }
    expect(await db.selectFrom("notification_events").select("state").execute()).toEqual([{ state: "resolved" }]);
  });

  it.each(["approval", "question"] as const)("pushes a pending %s once after 15 seconds with private copy by default", async kind => {
    await request(kind);
    await router.flush(); await router.tick();
    expect(send).not.toHaveBeenCalled();
    now += 15_000;
    await router.tick(); await router.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ kind, title: "Matrix OS", body: kind === "approval" ? "Your agent needs approval" : "Your agent has a question" });
    expect(JSON.stringify(send.mock.calls)).not.toContain("Private");
  });

  it("does not push an approval answered during the grace", async () => {
    const ids = await request();
    await router.flush();
    await repository.appendRunActivities(owner, ids.chatId, ids.runId, [{ ...ids, id: "activity_answered", type: "approval.resolved",
      approvalId: "approval_attention", decision: "approve", occurredAt: new Date(now + 1000).toISOString() }]);
    now += 15_000; await router.tick();
    expect(send).not.toHaveBeenCalled();
  });

  it("recovers a committed request when the process dies before enqueue", async () => {
    stream.shutdown();
    await request();
    await router.close();
    router = createNotificationRouter({ db, ownerId: owner.ownerId, preferences, transport: { send }, now: () => now });
    await router.reconcile();
    now += 15_000; await router.tick(); await router.reconcile(); await router.tick();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(["kind", "phone", "unavailable"])("fails closed for %s preferences", async reason => {
    await request(); await router.flush();
    if (reason === "unavailable") preferences.mockRejectedValue(new Error("private storage diagnostic"));
    else preferences.mockResolvedValue({ ...DEFAULT_NOTIFICATION_PREFERENCES,
      events: { ...DEFAULT_NOTIFICATION_PREFERENCES.events, approval: reason !== "kind" },
      phone: { ...DEFAULT_NOTIFICATION_PREFERENCES.phone, mode: reason === "phone" ? "never" : "when_away" } });
    now += 15_000; await router.tick();
    expect(send).not.toHaveBeenCalled();
  });

  it("does not revive requests from before the A6 migration or finished runs", async () => {
    const ids = await request();
    await router.flush();
    await db.deleteFrom("notification_events").execute();
    await db.updateTable("notification_schema_migrations").set({ applied_at: new Date(now + 1000) } as never).where("version", "=", 2).execute();
    await router.reconcile();
    expect(await db.selectFrom("notification_events").selectAll().execute()).toEqual([]);
    await repository.finishRun(owner, { ...ids, outcome: "completed", completedAt: new Date(now + 2000).toISOString() });
    now += 15_000; await router.reconcile(); await router.tick();
    expect(send).not.toHaveBeenCalled();
  });

  it("uses opt-in preview and retries transport failures with a three-attempt cap", async () => {
    await request("question"); await router.flush();
    preferences.mockResolvedValue({ ...DEFAULT_NOTIFICATION_PREFERENCES,
      content: { showPreview: true, sound: false, timeSensitive: true } });
    send.mockRejectedValue(new Error("transport unavailable"));
    now += 15_000; await router.tick();
    expect(send.mock.calls[0][0]).toMatchObject({ body: "Private question", sound: false, timeSensitive: true });
    now += 2000; await router.tick(); now += 8000; await router.tick(); now += 30_000; await router.tick();
    expect(send).toHaveBeenCalledTimes(3);
    expect(await db.selectFrom("notification_events").select(["state", "push_attempts"]).execute()).toEqual([{ state: "failed", push_attempts: 3 }]);
    expect(await db.selectFrom("notification_attempts").select("outcome").execute()).toHaveLength(3);
  });

  it("ignores late work after shutdown", async () => {
    await request(); await router.flush(); await router.close();
    now += 15_000; await router.tick(); await router.reconcile();
    expect(send).not.toHaveBeenCalled();
  });

  it("recovers a claim abandoned before send and rejects a stale worker's completion", async () => {
    await request(); await router.flush(); now += 15_000;
    const persistence = createNotificationRepository(db, owner.ownerId);
    const [abandoned] = await persistence.claim(now);
    expect(abandoned?.state).toBe("sending");
    await router.close();
    router = createNotificationRouter({ db, ownerId: owner.ownerId, preferences, transport: { send }, now: () => now });
    now += 61_000; await router.tick();
    await persistence.finish(abandoned!, "failed", now);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await db.selectFrom("notification_events").select("state").execute()).toEqual([{ state: "pushed" }]);
  });

  it("serializes overlapping gateway schedulers without duplicate transport calls", async () => {
    await request(); await router.flush(); now += 15_000;
    const other = createNotificationRouter({ db, ownerId: owner.ownerId, preferences, transport: { send }, now: () => now });
    try {
      await Promise.all([router.reconcile(), other.reconcile()]);
      await Promise.all([router.tick(), other.tick()]);
      expect(send).toHaveBeenCalledTimes(1);
      expect(await db.selectFrom("notification_attempts").select("outcome").execute()).toEqual([{ outcome: "sent" }]);
    } finally { await other.close(); }
  });

  it("does not enqueue or recover another owner's requests", async () => {
    await request("approval", { type: "personal", ownerId: "owner_foreign" });
    await router.flush(); await router.reconcile(); now += 15_000; await router.tick();
    expect(send).not.toHaveBeenCalled();
    expect(await db.selectFrom("notification_events").selectAll().execute()).toEqual([]);
  });

  it("does not push submitted input while its runner is still settling the answer", async () => {
    const ids = await request("question"); await router.flush();
    await repository.appendRunActivities(owner, ids.chatId, ids.runId, [{ ...ids, id: "activity_submitted", type: "input.submitted",
      requestId: "input_attention", clientRequestId: "req_answer", occurredAt: new Date(now + 1000).toISOString() }]);
    now += 15_000; await router.tick();
    expect(send).not.toHaveBeenCalled();
  });

  it("retains a question when the scheduler runs during answer submission before delivery fails and reopens it", async () => {
    const ids = await request("question"); await router.flush();
    await repository.appendRunActivities(owner, ids.chatId, ids.runId, [{ ...ids, id: "activity_reopen_submission", type: "input.submitted",
      requestId: "input_attention", clientRequestId: "req_answer", occurredAt: new Date(now + 1000).toISOString() }]);
    now += 15_000; await router.tick();
    expect(send).not.toHaveBeenCalled();
    expect(await db.selectFrom("notification_events").select(["state", "push_attempts"]).execute()).toEqual([{ state: "open", push_attempts: 0 }]);
    expect(await db.selectFrom("notification_attempts").selectAll().execute()).toEqual([]);
    // Keep the deferral durable across router restart, then use Chat's real retry producer.
    await router.close();
    router = createNotificationRouter({ db, ownerId: owner.ownerId, preferences, transport: { send }, now: () => now });
    expect(await repository.reopenInputSubmission(owner, { ...ids, requestId: "input_attention", submissionId: "activity_reopen_submission" })).toBe(true);
    await router.flush(); await router.reconcile();
    now += 2000; await router.tick(); await router.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(await db.selectFrom("notification_events").select("id").execute()).toHaveLength(1);
  });

  it.each(["answered", "cancelled", "expired", "finished"] as const)("resolves a deferred in-flight question only after a terminal outcome: %s", async outcome => {
    const ids = await request("question"); await router.flush();
    await repository.appendRunActivities(owner, ids.chatId, ids.runId, [{ ...ids, id: "activity_terminal_submission", type: "input.submitted",
      requestId: "input_attention", clientRequestId: "req_answer", occurredAt: new Date(now + 1000).toISOString() }]);
    now += 15_000; await router.tick();
    expect(await db.selectFrom("notification_events").select(["state", "push_attempts"]).execute()).toEqual([{ state: "open", push_attempts: 0 }]);
    if (outcome === "finished") await repository.finishRun(owner, { ...ids, outcome: "completed", completedAt: new Date(now).toISOString() });
    else await repository.appendRunActivities(owner, ids.chatId, ids.runId, [{ ...ids, id: "activity_terminal_resolution", type: "input.resolved",
      requestId: "input_attention", reason: outcome, occurredAt: new Date(now).toISOString() }]);
    now += 2000; await router.tick(); await router.reconcile(); await router.tick();
    // Both scheduler claims can skip the row while the committed outbox resolves it.
    await router.flush();
    expect(send).not.toHaveBeenCalled();
    expect(await db.selectFrom("notification_events").select("state").execute()).toEqual([{ state: "resolved" }]);
    expect(await db.selectFrom("notification_attempts").selectAll().execute()).toEqual([]);
  });

  it("withholds command arguments in approval previews even when preview is enabled", async () => {
    const ids = await request(); await router.flush();
    await repository.appendRunActivities(owner, ids.chatId, ids.runId, [{ ...ids, id: "activity_command_preview", type: "approval.requested",
      approvalId: "approval_command", title: "Run a command · “echo customer-data”", safeDescription: "echo customer-data",
      risk: "low", allowedDecisions: ["approve"], occurredAt: new Date(now).toISOString() }]);
    preferences.mockResolvedValue({ ...DEFAULT_NOTIFICATION_PREFERENCES, content: { showPreview: true, sound: true, timeSensitive: false } });
    await router.flush(); now += 15_000; await router.tick();
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(send.mock.calls)).not.toContain("customer-data");
  });

  it("records an active successful send during the shutdown drain so restart cannot repeat it", async () => {
    await request(); await router.flush(); now += 15_000;
    let release!: () => void;
    send.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const tick = router.tick();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const close = router.close(); release(); await tick; await close;
    expect(await db.selectFrom("notification_events").select("state").execute()).toEqual([{ state: "pushed" }]);
    router = createNotificationRouter({ db, ownerId: owner.ownerId, preferences, transport: { send }, now: () => now });
    now += 61_000; await router.tick();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("defers local throttling until capacity returns without consuming provider attempts", async () => {
    await request(); await router.flush(); now += 15_000;
    send.mockRejectedValueOnce(new NotificationDeferredError(now + 60_000));
    await router.tick(); now += 10_000; await router.tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(await db.selectFrom("notification_events").select("push_attempts").execute()).toEqual([{ push_attempts: 0 }]);
    expect(await db.selectFrom("notification_attempts").selectAll().execute()).toEqual([]);
    now += 50_000; await router.tick();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each(["primary", "staging"])("routes canonical Codex approval and reply pushes on %s without duplicate thread alerts", async runtimeSlot => {
    const homePath = await mkdtemp(join(tmpdir(), "matrix-a6-runtime-"));
    vi.stubEnv("MATRIX_USER_ID", owner.ownerId); vi.stubEnv("MATRIX_HANDLE", "attention-test"); vi.stubEnv("MATRIX_NOTIFICATIONS_ROUTER", "on");
    vi.stubEnv("MATRIX_RUNTIME_SLOT", runtimeSlot);
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockImplementation(async () => Response.json({ data: [{ status: "ok" }] }));
    const runtime = createNotificationPreferenceRuntime({ homePath, env: process.env, reviewStore: createReviewStore({ homePath }) });
    const threads = createCodingAgentThreadStore({ homePath, providers: [{ providerId: "codex", startThread({ thread, nextEventId }) {
      return [AgentThreadEventSchema.parse({ type: "approval.requested", eventId: nextEventId(), threadId: thread.id,
        occurredAt: new Date(now).toISOString(), approval: { approvalId: "appr_attention", threadId: thread.id,
          title: "Private approval", safeDescription: "Review the request", risk: "low", actionKind: "command",
          allowedDecisions: ["approve", "decline"], correlationId: "corr_attention" } })];
    } }] });
    const configPath = join(homePath, "system/config.json");
    await runtime.legacy.preferences.load({ userId: owner.ownerId, source: "configured-container" });
    await writeFile(configPath, JSON.stringify({ channels: {} }));
    const tokens = createPushTokenStore(db);
    await tokens.register({ token: "test_device_token", platform: "ios", ownerId: owner.ownerId, seenAt: new Date(now), maxPerOwner: 16 });
    const services = { kyselyInstance: db, chatRepository: repository } as unknown as OwnerDatabaseServices;
    await router.close(); stream.shutdown();
    const channels = initializeGatewayChannels({ homePath, configPath, codingAgentThreadStore: threads,
      codingAgentNotificationPreferenceStore: runtime.legacy, notificationServices: services, pushTokens: tokens,
      conversations: createConversationStore(homePath), dispatcher: { dispatch: async () => { throw new Error("unused"); } } as never,
      finalizeWithSummary: async () => {}, logBestEffortFailure: vi.fn(), channelStt: async () => { throw new Error("unused"); } });
    router = services.notificationRouter!;
    stream = createGatewayChatEventStream({ repository, capture: vi.fn(), onChatEvent: input => services.notificationRouter?.onChatEvent(input) });
    const legacySend = vi.spyOn(channels.channelManager, "send").mockResolvedValue(undefined);
    try {
      const ids = await request();
      const created = await threads.createThread({ userId: owner.ownerId, source: "configured-container" }, { providerId: "codex", prompt: "Review",
        clientRequestId: `req_${ids.runId.slice(4)}` });
      expect(created.snapshot.thread.status).toBe("waiting_for_approval");
      await router.flush(); now += 15_000; await router.tick();
      expect(legacySend).not.toHaveBeenCalled();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const approval = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)[0];
      expect(approval).toMatchObject({ channelId: "attention", badge: 0,
        data: { v: 1, handle: "attention-test", runtimeSlot, target: { type: "chat", chatId: ids.chatId } }, interruptionLevel: "active" });
      const principal = { userId: owner.ownerId, source: "configured-container" as const };
      await threads.ingestProviderEvents(principal, created.snapshot.thread.id, { events: [AgentThreadEventSchema.parse({
        type: "thread.completed", threadId: created.snapshot.thread.id, eventId: "evt_canonical_finished",
        outcome: "completed", occurredAt: new Date(now).toISOString(),
      })] });
      const { snapshot } = createCanonicalChatFixture("running");
      await repository.finishRun(owner, { ...ids, outcome: "completed", completedAt: new Date(now).toISOString(),
        output: { id: "msg_runtime_reply", ...ids, turnId: snapshot.turns[0]!.id, role: "assistant", seq: 2,
          state: "committed", createdAt: new Date(now).toISOString(), parts: [{ type: "text", text: "Private runtime reply" }] },
      });
      await router.flush(); now += 60_000; await router.tick();
      expect(legacySend).not.toHaveBeenCalled();
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      const messages = fetchSpy.mock.calls.slice(1).map(([, init]) => JSON.parse(init?.body as string)[0]);
      const reply = messages.find(message => message.channelId === "replies");
      expect(reply).toMatchObject({ channelId: "replies", badge: 1,
        collapseId: ids.chatId, body: "Your agent finished a reply", interruptionLevel: "active",
        data: { v: 1, handle: "attention-test", runtimeSlot, target: { type: "chat", chatId: ids.chatId } } });
      expect(messages.find(message => message.data.type === "dismiss")).toMatchObject({ contentAvailable: true,
        data: { v: 1, type: "dismiss", handle: "attention-test", runtimeSlot, notificationIds: [approval.data.notificationId], badge: 1 } });
      await repository.updateReadState(owner, ids.chatId, { type: "mark_read", throughSeq: 2, baseVersion: 0 });
      await router.flush();
      await router.tick();
      expect(fetchSpy).toHaveBeenCalledTimes(4);
      expect(JSON.parse(fetchSpy.mock.calls[3][1]?.body as string)[0]).toMatchObject({ contentAvailable: true,
        data: { type: "dismiss", notificationIds: [reply.data.notificationId], badge: 0 } });
      vi.stubEnv("MATRIX_NOTIFICATIONS_ROUTER", "off");
      await threads.createThread({ userId: owner.ownerId, source: "configured-container" }, { providerId: "codex", prompt: "Review",
        clientRequestId: "req_standalone" });
      await vi.waitFor(() => expect(legacySend).toHaveBeenCalledTimes(1));
    } finally {
      await channels.closeChannels(); await channels.channelManager.stop(); await threads.shutdownTurns();
      await rm(homePath, { recursive: true, force: true });
    }
  });

  it.each(["pending", "answered", "foreign"])("reconciles bot questions only for a still-pending designated owner: %s", async state => {
    const botDb = repository.kysely as unknown as Kysely<OwnerBotDatabase>;
    await bootstrapBotDatabase(botDb);
    const chatId = "chat_bot_attention", botId = "bot_attention123";
    await repository.create(owner, { id: chatId, clientRequestId: "req_bot_attention", title: "Private bot chat" });
    const timestamp = new Date(now).toISOString();
    const task = await createBotTasksRepository(botDb).create({ ownerId: owner.ownerId, botId, chatId, now: timestamp });
    const interactions = createBotInteractionsRepository(botDb);
    const { interaction } = await interactions.create({ ownerId: owner.ownerId, botId, chatId, taskId: task.taskId,
      kind: "question", payload: { kind: "question", questions: [{ questionId: "q1", header: "Choice", question: "Private question?" }] },
      responderActorId: state === "foreign" ? "owner_foreign" : owner.ownerId, blocking: true,
      now: timestamp, expiresAt: new Date(now + 60_000).toISOString() });
    await router.reconcile();
    if (state === "answered") await interactions.resolve({ ownerId: owner.ownerId, interactionId: interaction.interactionId,
      baseRevision: 1, responderActorId: owner.ownerId, resolution: { answers: { q1: "yes" } }, now: new Date(now + 1000).toISOString() });
    now += 15_000; await router.tick();
    expect(send).toHaveBeenCalledTimes(state === "pending" ? 1 : 0);
    expect(JSON.stringify(send.mock.calls)).not.toContain("Private");
  });

  // The hosted PostgreSQL lane requires its URL before collection; unit WASM is unsuitable for this full-size burst.
  it.runIf(!!process.env.MATRIX_TEST_POSTGRES_URL)("persists the 1,001st approval when the synchronous enqueue burst fills the bounded queue", async () => {
    stream.shutdown();
    const ids = await request();
    const overflowRun = await startRun(owner, "accepted");
    await repository.finishRun(owner, { ...overflowRun.ids, outcome: "failed", completedAt: new Date(now).toISOString() });
    const terminal = toOutbox(await repository.kysely.selectFrom("chat_outbox").selectAll()
      .where("event_type", "=", "run.failed").executeTakeFirstOrThrow());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (let batch = 0; batch < 20; batch++) {
      await repository.appendRunActivities(owner, ids.chatId, ids.runId, Array.from({ length: 50 }, (_, offset) => {
        const index = batch * 50 + offset;
        return { ...ids, id: `activity_burst_${index}`, type: "approval.requested" as const, approvalId: `approval_burst_${index}`,
          title: "Review request", risk: "low" as const, allowedDecisions: ["approve" as const], occurredAt: new Date(now).toISOString() };
      }));
    }
    // Replay actual committed producer records into the synchronous sink before its worker can settle.
    const rows = await repository.kysely.selectFrom("chat_outbox").selectAll().where("event_type", "=", "run.activity").orderBy("cursor").execute();
    const events = rows.map(toOutbox).flatMap(event => {
      const content = event.payload.streamContent as { activities?: { id: string; type: string }[] } | undefined;
      return (content?.activities ?? []).filter(activity => activity.type === "approval.requested").map(activity =>
        ({ ...event, payload: { ...event.payload, streamContent: { ...content, activities: [activity] } } }));
    });
    expect(events).toHaveLength(1001);
    for (const event of events) router.onChatEvent({ owner, event });
    router.onChatEvent({ owner, event: terminal });
    router.onChatEvent({ owner, event: terminal });
    await router.flush(); await router.reconcile();
    const records = await db.selectFrom("notification_events").select(["id", "dedupe_key"]).execute();
    expect(records).toHaveLength(1001);
    expect(warn).toHaveBeenCalledExactlyOnceWith("[notifications] Terminal events dropped while queue is full", { dropped: 2 });
    expect(new Set(records.map(row => row.dedupe_key)).size).toBe(1001);
    const last = records.find(row => row.dedupe_key.endsWith(":approval_burst_999"))!;
    // Isolate the overflow request's delivery after proving every source row was retained.
    await db.updateTable("notification_events").set({ state: "suppressed" }).where("id", "!=", last.id).execute();
    now += 15_000; await router.tick(); await router.tick();
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: last.id }), expect.any(Function));
  }, 60_000);
});
