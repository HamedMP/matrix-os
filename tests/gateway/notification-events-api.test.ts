import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Kysely } from "kysely";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "@matrix-os/contracts";
import { parseNotificationAlert, parseNotificationDismiss } from "../../apps/mobile/lib/notifications/wire.js";
import { createPushAdapter } from "../../packages/gateway/src/channels/push.js";
import { createGatewayChatEventStream } from "../../packages/gateway/src/chat/gateway-event-stream.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createPushDeliveryReceipts } from "../../packages/gateway/src/notifications/delivery-receipts.js";
import { createNotificationEventRoutes } from "../../packages/gateway/src/notifications/event-routes.js";
import { createExpoNotificationTransport } from "../../packages/gateway/src/notifications/expo-transport.js";
import { createPushTokenStore } from "../../packages/gateway/src/notifications/push-tokens.js";
import { createNotificationRouter } from "../../packages/gateway/src/notifications/router.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../packages/gateway/src/notifications/schema.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal.js";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat.js";
import { createCollaborationTestDatabase, createRealCollaborationTestDatabase, type CollaborationTestDatabase } from "./collaboration-test-support.js";

const owner = { type: "personal" as const, ownerId: "owner_notification_events" };
const alias = "user_notification_events";
const foreign = { type: "personal" as const, ownerId: "owner_foreign" };
const handle = "test-computer";
const opened = "10000000-0000-4000-a000-000000000001";
const queued = "10000000-0000-4000-a000-000000000002";
const elapsed = "10000000-0000-4000-a000-000000000003";
const anotherOwner = "10000000-0000-4000-a000-000000000004";
const missing = "10000000-0000-4000-a000-000000000005";

describe("owner notification reconciliation HTTP API", () => {
  let fixture: CollaborationTestDatabase;
  let repository: ChatRepository;
  let db: Kysely<NotificationDatabase>;
  let app: Hono;
  let now: number;

  function mount(configuredHandle: string | undefined, database: Kysely<NotificationDatabase> | null = db, runtimeSlot?: string) {
    const app = new Hono();
    app.use(async (c, next) => {
      markAuthContextReady(c);
      const identities = { "Bearer synthetic-owner": owner.ownerId, "Bearer synthetic-alias": alias, "Bearer synthetic-foreign": foreign.ownerId };
      const identity = identities[c.req.header("authorization") as keyof typeof identities];
      if (identity) setPlatformVerifiedPrincipal(c, identity);
      await next();
    });
    app.route("/api/notifications", createNotificationEventRoutes({
      db: database, now: () => now,
      env: { MATRIX_USER_ID: owner.ownerId, MATRIX_CLERK_USER_ID: alias, MATRIX_HANDLE: configuredHandle, MATRIX_RUNTIME_SLOT: runtimeSlot },
    }));
    return app;
  }

  beforeEach(async () => {
    fixture = await (process.env.MATRIX_TEST_POSTGRES_URL
      ? createRealCollaborationTestDatabase() : createCollaborationTestDatabase());
    repository = new ChatRepository(fixture.db);
    await repository.bootstrap();
    db = repository.kysely as unknown as Kysely<NotificationDatabase>;
    await bootstrapNotificationDatabase(db);
    now = Date.now() + 1000;
    app = mount(handle);
  });
  afterEach(async () => { vi.restoreAllMocks(); await fixture?.destroy(); });

  function request(path: string, auth = "synthetic-owner", init: RequestInit = {}) {
    return app.request(`/api/notifications${path}`, {
      ...init,
      headers: { authorization: `Bearer ${auth}`, "x-matrix-handle": "forged-computer", ...init.headers },
    });
  }

  async function seedEvent(id: string, state: "open" | "pushed", ownerId = owner.ownerId, expiresAt = now + 60_000, database = db) {
    await database.insertInto("notification_events").values({
      id, owner_id: ownerId, dedupe_key: id, kind: "approval", source: "canonical_chat",
      source_ref: "activity_fixture", chat_id: "chat_fixture", run_id: null, message_seq: null, thread_id: null,
      title: "Private alert title", preview: "Private alert preview", urgency: "high", state,
      phone_send_after: new Date(now + 1000), evaluated_at: null, claimed_at: null, claim_token: null,
      push_attempts: 0, expires_at: new Date(expiresAt), created_at: new Date(now), resolved_at: null,
    }).execute();
  }

  async function requestApproval() {
    const { snapshot } = createCanonicalChatFixture("running");
    const chatId = snapshot.chat.id;
    const run = snapshot.runs[0]!;
    const approvalId = "approval_notification_a10";
    await repository.create(owner, { id: chatId, clientRequestId: "req_notification_a10", title: "Owner chat" });
    await repository.admitTurn(owner, { chatId, baseRevision: 0, message: snapshot.messages[0]!,
      turn: { ...snapshot.turns[0]!, status: "accepted" }, run: { ...run, status: "accepted" } });
    await repository.markRunRunning(owner, { chatId, runId: run.id, startedAt: new Date(now).toISOString() });
    await repository.updateReadState(owner, chatId, { type: "mark_unread" });
    await repository.appendRunActivities(owner, chatId, run.id, [{
      id: "activity_notification_a10", type: "approval.requested", runId: run.id, chatId, approvalId,
      title: "Sensitive approval title", risk: "low", allowedDecisions: ["approve"], occurredAt: new Date(now).toISOString(),
    }]);
    return { chatId, runId: run.id, approvalId };
  }

  it("returns stable, owner-only open IDs and the actual Chat badge across pages", async () => {
    await seedEvent(queued, "open");
    await seedEvent(opened, "pushed");
    await seedEvent(elapsed, "pushed", owner.ownerId, now);
    await seedEvent(anotherOwner, "open", foreign.ownerId);

    const { snapshot } = createCanonicalChatFixture("running");
    const chatId = snapshot.chat.id;
    await repository.create(owner, { id: chatId, clientRequestId: "req_notification_badge", title: "Private chat title" });
    const run = snapshot.runs[0]!;
    await repository.admitTurn(owner, {
      chatId, baseRevision: 0, message: snapshot.messages[0]!,
      turn: { ...snapshot.turns[0]!, status: "accepted" }, run: { ...run, status: "accepted" },
    });
    await repository.markRunRunning(owner, { chatId, runId: run.id, startedAt: run.createdAt });
    await repository.appendAssistantDelta(owner, {
      chatId, runId: run.id, messageId: "msg_notification_badge", delta: "Committed reply", createdAt: run.createdAt,
    });
    await repository.finishRun(owner, { chatId, runId: run.id, outcome: "completed", completedAt: run.createdAt });
    await repository.create(foreign, { id: "chat_foreign_unread", clientRequestId: "req_foreign_unread", title: "Foreign chat" });
    await repository.updateReadState(foreign, "chat_foreign_unread", { type: "mark_unread" });

    const response = await request("?state=open&limit=1", "synthetic-alias");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const first = await response.json();
    expect(first).toEqual({ handle, badge: 1, notifications: [{ id: opened }], nextCursor: expect.any(String) });
    expect(await (await request(`?state=open&limit=1&cursor=${encodeURIComponent(first.nextCursor)}`)).json())
      .toEqual({ handle, badge: 1, notifications: [{ id: queued }], nextCursor: null });

    const oldReadState = (await repository.get(owner, chatId))!.readState!;
    await repository.updateReadState(owner, chatId, {
      type: "mark_read", throughSeq: oldReadState.latestIncomingSeq, baseVersion: oldReadState.version,
    });
    expect(await (await request("?state=open")).json())
      .toEqual({ handle, badge: 0, notifications: [{ id: opened }, { id: queued }], nextCursor: null });
    await repository.updateReadState(owner, chatId, { type: "mark_unread" });
    expect(await (await request("?state=open")).json()).toMatchObject({ badge: 1 });
  });

  it("counts only active unread Chats in the phone badge", async () => {
    const archivedId = "chat_to_archive";
    const activeId = "chat_still_active";
    for (const id of [archivedId, activeId]) {
      await repository.create(owner, { id, clientRequestId: `req_${id}`, title: "Unread Chat" });
      await repository.updateReadState(owner, id, { type: "mark_unread" });
    }
    expect(await (await request("?state=open")).json()).toMatchObject({ badge: 2 });

    const before = (await repository.get(owner, archivedId))!;
    const archived = await repository.update(owner, archivedId, { baseRevision: before.chat.revision, lifecycle: "archived" });
    expect(await (await request("?state=open")).json()).toMatchObject({ badge: 1 });

    await repository.update(owner, archivedId, { baseRevision: archived.chat.revision, lifecycle: "active" });
    expect(await (await request("?state=open")).json()).toMatchObject({ badge: 2 });
  });

  it("resolves a single owned ID idempotently and rejects foreign actors and invalid input", async () => {
    await seedEvent(opened, "pushed");
    await seedEvent(queued, "open");
    await seedEvent(anotherOwner, "pushed", foreign.ownerId);
    const post = { method: "POST" };
    expect((await request(`/${opened}/opened`, "synthetic-foreign", post)).status).toBe(403);
    expect((await request("?state=open", "synthetic-foreign")).status).toBe(403);
    expect((await request("?state=open", "unknown")).status).toBe(401);
    for (const id of [opened, opened, anotherOwner, missing]) {
      expect((await request(`/${id}/opened`, "synthetic-alias", post)).status).toBe(204);
    }
    expect(await db.selectFrom("notification_events").select(["id", "state"]).orderBy("id").execute()).toEqual([
      { id: opened, state: "resolved" }, { id: queued, state: "open" }, { id: anotherOwner, state: "pushed" },
    ]);
    expect((await request("/not-a-uuid/opened", "synthetic-owner", post)).status).toBe(400);
    expect((await request(`/${queued}/opened`, "synthetic-owner", { ...post, body: "x".repeat(1025) })).status).toBe(413);
    for (const query of ["?state=all", "?state=open&limit=0", "?state=open&limit=101", "?state=open&cursor=invalid",
      "?state=open&ownerId=foreign", "?state=open&state=open"]) {
      expect((await request(query)).status).toBe(400);
    }
  });

  it("does not advertise a successful snapshot without a valid computer identity or owner database", async () => {
    app = mount(undefined);
    expect((await request("?state=open")).status).toBe(503);
    app = mount("invalid handle");
    expect((await request("?state=open")).status).toBe(503);
    app = mount(handle, null);
    expect((await request("?state=open")).status).toBe(503);
  });

  it("reports distinct boot identities and feeds for the same handle across runtime slots", async () => {
    const staging = await (process.env.MATRIX_TEST_POSTGRES_URL
      ? createRealCollaborationTestDatabase() : createCollaborationTestDatabase());
    try {
      await new ChatRepository(staging.db).bootstrap();
      const stagingDb = staging.db as unknown as Kysely<NotificationDatabase>;
      await bootstrapNotificationDatabase(stagingDb);
      await seedEvent(opened, "pushed");
      await seedEvent(missing, "pushed");
      await seedEvent(queued, "pushed", owner.ownerId, now + 60_000, stagingDb);
      const forged = (slot: string) => ({ headers: { "x-matrix-runtime-slot": slot } });

      app = mount(handle, stagingDb, "staging");
      const stagingFeed = await request("?state=open", "synthetic-owner", forged("primary"));
      expect(await stagingFeed.json()).toEqual({ handle, runtimeSlot: "staging", badge: 0,
        notifications: [{ id: queued }], nextCursor: null });
      expect((await request(`/${opened}/opened`, "synthetic-owner", { method: "POST", ...forged("primary") })).status).toBe(204);

      app = mount(handle, db, "primary");
      const primaryFeed = await request("?state=open&limit=1", "synthetic-owner", forged("staging"));
      const firstPage = await primaryFeed.json();
      expect(firstPage).toEqual({ handle, runtimeSlot: "primary", badge: 0,
        notifications: [{ id: opened }], nextCursor: expect.any(String) });
      const secondPage = await request(`?state=open&limit=1&cursor=${encodeURIComponent(firstPage.nextCursor)}`,
        "synthetic-owner", forged("staging"));
      expect(await secondPage.json()).toEqual({ handle, runtimeSlot: "primary", badge: 0,
        notifications: [{ id: missing }], nextCursor: null });

      app = mount(handle, db, "../primary");
      const ambiguous = await request("?state=open", "synthetic-owner", forged("primary"));
      expect(ambiguous.status).toBe(200);
      expect(await ambiguous.json()).not.toHaveProperty("runtimeSlot");
    } finally { await staging.destroy(); }
  });

  it("dismisses a late accepted push after the owned row resolves, including after a router restart", async () => {
    const runtimeSlot = "staging";
    app = mount(handle, db, runtimeSlot);
    const tokens = createPushTokenStore(db);
    const push = createPushAdapter({ tokens, ownerId: owner.ownerId, handle, runtimeSlot, now: () => now,
      attentionReceipts: createPushDeliveryReceipts(db) });
    const transport = createExpoNotificationTransport({ db, ownerId: owner.ownerId, push });
    const preferences = async () => DEFAULT_NOTIFICATION_PREFERENCES;
    const first = createNotificationRouter({ db, ownerId: owner.ownerId, transport, preferences, now: () => now });
    const another = createNotificationRouter({ db, ownerId: owner.ownerId, transport, preferences, now: () => now });
    let restarted: ReturnType<typeof createNotificationRouter> | undefined;
    const stream = createGatewayChatEventStream({ repository, capture: vi.fn(), onChatEvent: first.onChatEvent });
    let releaseVisible!: () => void;
    const visibleInFlight = new Promise<void>(resolve => { releaseVisible = resolve; });
    const batches: Record<string, unknown>[][] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const batch = JSON.parse(String(init?.body)) as Record<string, unknown>[];
      batches.push(batch);
      if (batches.length === 1) await visibleInFlight;
      return Response.json({ data: batch.map(() => ({ status: "ok" })) });
    });
    try {
      await push.registerToken("owner_accepted_device", "ios", owner.ownerId);
      await push.registerToken("foreign_device", "ios", foreign.ownerId);
      const { chatId } = await requestApproval();
      await first.flush();
      now += 15_000;
      const visible = first.tick();
      await vi.waitFor(() => expect(batches).toHaveLength(1));
      const { id } = await db.selectFrom("notification_events").select("id").executeTakeFirstOrThrow();
      expect(batches[0]).toMatchObject([{ to: "owner_accepted_device", badge: 1,
        data: { v: 1, notificationId: id, handle, runtimeSlot, target: { type: "chat", chatId } } }]);
      expect((await request(`/${id}/opened`, "synthetic-owner", { method: "POST" })).status).toBe(204);
      await another.tick();
      expect(batches).toHaveLength(1);
      await push.registerToken("owner_new_device", "ios", owner.ownerId);
      const state = (await repository.get(owner, chatId))!.readState!;
      await repository.updateReadState(owner, chatId, {
        type: "mark_read", throughSeq: state.latestIncomingSeq, baseVersion: state.version,
      });
      const closed = first.close();
      releaseVisible();
      await visible;
      await closed;
      restarted = createNotificationRouter({ db, ownerId: owner.ownerId, transport, preferences, now: () => now });
      await Promise.all([another.tick(), restarted.tick()]);
      await another.tick();
      expect(batches.map(batch => batch.map(message => (message.data as { type?: string }).type ?? "alert")))
        .toEqual([["alert"], ["dismiss"]]);
      expect(batches[1]).toEqual([{
        to: "owner_accepted_device", contentAvailable: true, _contentAvailable: true, priority: "normal", ttl: 120,
        data: { v: 1, type: "dismiss", handle, runtimeSlot, notificationIds: [id], badge: 0 },
      }]);
      const delivered = parseNotificationAlert(batches[0]?.[0]?.data);
      const dismiss = parseNotificationDismiss({
        notification: null,
        data: { dataString: JSON.stringify(batches[1]?.[0]?.data) },
      });
      // Expo SDK 58's iOS bridge passes the APNs body as data.dataString.
      expect(delivered).toMatchObject({ handle, runtimeSlot, notificationId: id });
      expect(dismiss).toMatchObject({ handle, runtimeSlot });
      expect(dismiss?.notificationIds).toEqual([delivered?.notificationId]);
      expect(await (await request("?state=open")).json()).toEqual({ handle, runtimeSlot, badge: 0, notifications: [], nextCursor: null });
    } finally {
      releaseVisible();
      stream.shutdown();
      await first.close();
      await another.close();
      await restarted?.close();
      push.dispose();
    }
  });

  it("recovers an answer written while offline after only one phone accepted the visible alert", async () => {
    const push = createPushAdapter({ tokens: createPushTokenStore(db), ownerId: owner.ownerId, handle, now: () => now,
      attentionReceipts: createPushDeliveryReceipts(db) });
    const options = { db, ownerId: owner.ownerId, transport: createExpoNotificationTransport({ db, ownerId: owner.ownerId, push }),
      preferences: async () => DEFAULT_NOTIFICATION_PREFERENCES, logger: { warn: vi.fn() }, now: () => now };
    const first = createNotificationRouter(options);
    const recovered = createNotificationRouter(options);
    const stream = createGatewayChatEventStream({ repository, capture: vi.fn(), onChatEvent: first.onChatEvent });
    const batches: { to: string; data: { type?: string } }[][] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const batch = JSON.parse(String(init?.body)) as (typeof batches)[number];
      batches.push(batch);
      return Response.json({ data: batch.map(message => ({ status: message.to === "temporary_failure" ? "error" : "ok" })) });
    });
    try {
      await push.registerToken("accepted_phone", "ios", owner.ownerId);
      await push.registerToken("temporary_failure", "ios", owner.ownerId);
      const approval = await requestApproval();
      await first.flush();
      for (const delay of [15_000, 2_000, 8_000]) { now += delay; await first.tick(); }
      const event = await db.selectFrom("notification_events").select(["id", "state"]).executeTakeFirstOrThrow();
      expect(event.state).toBe("failed");
      expect(await (await request("?state=open")).json()).toMatchObject({ notifications: [{ id: event.id }] });
      stream.shutdown();
      await first.close();
      await repository.appendRunActivities(owner, approval.chatId, approval.runId, [{
        ...approval, id: "activity_late_answer", type: "approval.resolved", decision: "approve",
        occurredAt: new Date(now).toISOString(),
      }]);

      await recovered.reconcile();
      await recovered.tick();
      expect(batches).toHaveLength(4);
      expect(batches[3]).toMatchObject([{ to: "accepted_phone", data: { type: "dismiss", notificationIds: [event.id] } }]);
      expect(await (await request("?state=open")).json()).toMatchObject({ notifications: [] });
    } finally {
      stream.shutdown();
      await first.close();
      await recovered.close();
      push.dispose();
    }
  });

  it("retries only the phone with a retryable dismissal ticket after restart", async () => {
    const receipts = createPushDeliveryReceipts(db);
    const push = createPushAdapter({ tokens: createPushTokenStore(db), ownerId: owner.ownerId, handle,
      attentionReceipts: receipts, now: () => now });
    const options = { db, ownerId: owner.ownerId, transport: createExpoNotificationTransport({ db, ownerId: owner.ownerId, push }),
      preferences: async () => DEFAULT_NOTIFICATION_PREFERENCES, logger: { warn: vi.fn() }, now: () => now };
    const first = createNotificationRouter(options);
    const restarted = createNotificationRouter(options);
    const stream = createGatewayChatEventStream({ repository, capture: vi.fn(), onChatEvent: first.onChatEvent });
    const devices = { accepted: "phone_accepted", retryable: "phone_retryable", gone: "phone_gone", oversized: "phone_oversized" };
    const errorByToken = { [devices.retryable]: "MessageRateExceeded", [devices.gone]: "DeviceNotRegistered",
      [devices.oversized]: "MessageTooBig" };
    const dismissals: string[][] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const batch = JSON.parse(String(init?.body)) as { to: string; data: { type?: string } }[];
      if (batch[0]?.data.type === "dismiss") dismissals.push(batch.map(message => message.to).sort());
      const hasMixedResult = batch[0]?.data.type === "dismiss" && dismissals.length === 1;
      return Response.json({ data: batch.map(({ to }) => {
        const error = hasMixedResult ? errorByToken[to] : undefined;
        return error ? { status: "error", details: { error } } : { status: "ok" };
      }) });
    });
    try {
      for (const token of Object.values(devices)) await push.registerToken(token, "ios", owner.ownerId);
      await requestApproval();
      await first.flush(); now += 15_000; await first.tick();
      const { id } = await db.selectFrom("notification_events").select("id").executeTakeFirstOrThrow();
      expect((await request(`/${id}/opened`, "synthetic-owner", { method: "POST" })).status).toBe(204);
      await first.tick();
      expect(dismissals).toEqual([Object.values(devices).sort()]);
      const records = await db.selectFrom("notification_attempts").select(["device_id", "dismissed_at", "dismiss_after"])
        .where("event_id", "=", id).where("device_id", "is not", null).execute();
      for (const [status, token] of Object.entries(devices)) {
        const receipt = records.find(row => row.device_id === createHash("sha256").update(token).digest("hex"));
        expect(receipt).toMatchObject(status === "retryable"
          ? { dismissed_at: null, dismiss_after: new Date(now + 8000) }
          : { dismissed_at: expect.any(Date), dismiss_after: null });
      }
      await first.close();
      now += 7_999; await restarted.tick();
      expect(dismissals).toHaveLength(1);
      now++; await restarted.tick(); await restarted.tick();
      expect(dismissals).toEqual([Object.values(devices).sort(), [devices.retryable]]);
      expect(await push.getRegistrationStatus(devices.gone, owner.ownerId)).toEqual({ enabled: true, registered: false });
    } finally {
      stream.shutdown();
      await first.close();
      await restarted.close();
      push.dispose();
    }
  });
});
