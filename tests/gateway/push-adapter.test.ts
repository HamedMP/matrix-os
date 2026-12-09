import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely, sql } from "kysely";
import { createPushAdapter, PushTokenStorageUnavailableError, type PushAdapter } from "../../packages/gateway/src/channels/push.js";
import { createPushTokenStore, type PushTokenStore } from "../../packages/gateway/src/notifications/push-tokens.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../packages/gateway/src/notifications/schema.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { createPushDeliveryReceipts } from "../../packages/gateway/src/notifications/delivery-receipts.js";
import { createNotificationRepository } from "../../packages/gateway/src/notifications/repository.js";
import { createRealCollaborationTestDatabase } from "./collaboration-test-support.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

function expoOk(count = 1): Response {
  return new Response(JSON.stringify({ data: Array.from({ length: count }, (_, i) => ({ id: String(i), status: "ok" })) }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function sentMessages(fetchSpy: ReturnType<typeof vi.spyOn>, call = 0): Array<{ to: string; title: string; body: string; data: Record<string, unknown> }> {
  return JSON.parse(fetchSpy.mock.calls[call][1]?.body as string);
}

describe("push adapter with owner Postgres tokens", () => {
  let pglite: Awaited<ReturnType<typeof createTestPGlite>>;
  let db: Kysely<NotificationDatabase>;
  let store: PushTokenStore;
  let now: number;
  let cleanup: () => Promise<void>;
  const adapters: PushAdapter[] = [];

  function adapter(options: Partial<Parameters<typeof createPushAdapter>[0]> = {}): PushAdapter {
    const created = createPushAdapter({ tokens: store, now: () => now, ...options });
    adapters.push(created);
    return created;
  }

  async function storedTokens(): Promise<Array<{ token: string; owner_id: string; platform: string }>> {
    return db.selectFrom("notification_push_tokens").select(["token", "owner_id", "platform"]).orderBy("token").execute();
  }

  beforeEach(async () => {
    if (process.env.MATRIX_TEST_POSTGRES_URL) {
      const fixture = await createRealCollaborationTestDatabase();
      db = fixture.db as unknown as Kysely<NotificationDatabase>;
      cleanup = fixture.destroy;
    } else {
      pglite = await createTestPGlite();
      db = new Kysely<NotificationDatabase>({ dialect: pglite.dialect });
      cleanup = () => db.destroy();
    }
    await bootstrapNotificationDatabase(db);
    store = createPushTokenStore(db);
    now = Date.UTC(2026, 10, 12);
  });

  afterEach(async () => {
    for (const created of adapters.splice(0)) created.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
    await cleanup();
  });

  it("bootstraps the token table once and records its schema version", async () => {
    expect(await bootstrapNotificationDatabase(db)).toEqual({ applied: [] });
    const versions = await db.selectFrom("notification_schema_migrations").select(["version", "name"]).execute();
    expect(versions).toEqual([
      { version: 1, name: "push_tokens" }, { version: 2, name: "canonical_attention" },
      { version: 3, name: "attention_device_receipts" }, { version: 4, name: "push_consent" },
      { version: 5, name: "canonical_run_notifications" }, { version: 6, name: "coding_agent_notifications" },
      { version: 7, name: "notification_dismissals" },
      { version: 8, name: "notification_devices" },
      { version: 9, name: "computer_delivery" }, { version: 10, name: "rollback_compatible_delivery" },
      { version: 11, name: "agent_notifications" },
      { version: 12, name: "push_registration_generation" },
    ]);
  });

  it("canonical delivery honors unknown consent, durable off, and explicit re-enable", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => expoOk());
    const push = adapter({ handle: "test-computer", ownerId: "owner_a" });
    const identity = "phone_identity", token = "phone_delivery";
    const notification = { id: "11111111-2222-4333-8444-555555555555", ownerId: "owner_a", kind: "question" as const,
      title: "Matrix OS", body: "Your agent has a question", target: { type: "chat" as const, chatId: "chat_attention" },
      sound: true, timeSensitive: false, expiresAt: new Date(now + 60_000).toISOString() };
    expect(await push.getRegistrationStatus(identity, "owner_a")).toEqual({ enabled: null, registered: false });
    expect(await push.refreshToken(token, "ios", "owner_a", identity)).toBe(false);
    await push.sendAttention(notification);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await push.getRegistrationStatus(identity, "owner_a")).toEqual({ enabled: null, registered: false });
    await push.registerToken(token, "ios", "owner_a", identity);
    await push.sendAttention(notification);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await push.removeToken(identity, "owner_a", token);
    expect(await push.refreshToken(token, "ios", "owner_a", identity)).toBe(false);
    await push.sendAttention(notification);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await push.getRegistrationStatus(identity, "owner_a")).toEqual({ enabled: false, registered: false });
    await push.registerToken(token, "ios", "owner_a", identity);
    await push.sendAttention(notification);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(await push.getRegistrationStatus(identity, "owner_a")).toEqual({ enabled: true, registered: true });
    expect(sentMessages(fetchSpy, 1).map(message => message.to)).toEqual([token]);
  });

  it("does not submit an alert whose claim cleared while preparing the Expo request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => expoOk());
    const push = adapter({ handle: "test-computer", ownerId: "owner_a" });
    await push.registerToken("owner_device", "ios", "owner_a");
    const notification = { id: "11111111-2222-4333-8444-555555555555", ownerId: "owner_a", kind: "approval" as const,
      title: "Matrix OS", body: "Your agent needs approval", target: { type: "chat" as const, chatId: "chat_attention" },
      sound: true, timeSensitive: false, expiresAt: new Date(now + 60_000).toISOString() };
    const canSend = vi.fn().mockResolvedValue(false);
    await expect(push.sendAttention(notification, 0, canSend)).resolves.toBe(false);
    expect(canSend).toHaveBeenCalledOnce();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("upgrades an A5 owner database without resetting retained off consent", async () => {
    const push = adapter({ ownerId: "owner_a" });
    await push.registerToken("delivery", "ios", "owner_a", "identity");
    await push.removeToken("identity", "owner_a", "delivery");
    await push.registerToken("still-live", "ios", "owner_a", "second-phone");
    // Reproduce A5's deployed v1/v4 schema, then apply the current bootstrap.
    await db.transaction().execute(async trx => {
      await sql`DROP TRIGGER IF EXISTS rotate_push_registration_generation ON notification_push_tokens`.execute(trx);
      await sql`DROP FUNCTION IF EXISTS rotate_push_registration_generation()`.execute(trx);
      await sql`ALTER TABLE notification_push_tokens DROP COLUMN IF EXISTS registration_generation`.execute(trx);
      await trx.schema.dropTable("notification_attempts").execute();
      await trx.schema.dropTable("notification_events").execute();
      await trx.schema.dropTable("notification_devices").execute();
      await trx.deleteFrom("notification_schema_migrations").where("version", "not in", [1, 4]).execute();
    });
    expect(await bootstrapNotificationDatabase(db)).toEqual({ applied: [2, 3, 5, 6, 7, 8, 9, 10, 11, 12] });
    expect(await bootstrapNotificationDatabase(db)).toEqual({ applied: [] });
    expect(await push.getRegistrationStatus("identity", "owner_a")).toEqual({ enabled: false, registered: false });
    expect(await push.refreshToken("delivery", "ios", "owner_a", "identity")).toBe(false);
    const live = await db.selectFrom("notification_push_tokens").select("registration_generation")
      .where("token", "=", "still-live").executeTakeFirstOrThrow();
    expect(live.registration_generation).toMatch(/^[a-f0-9-]{36}$/);
    expect(await db.selectFrom("notification_events").selectAll().execute()).toEqual([]);
  });

  it("sends canonical attention with v1 tap identity, attention channel, expiry, and active interruption by default", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(expoOk());
    const push = adapter({ handle: "test-computer", ownerId: "owner_a" });
    await push.registerToken("token_owner", "ios", "owner_a");
    await push.registerToken("token_foreign", "android", "owner_b");
    await push.sendAttention({ id: "11111111-2222-4333-8444-555555555555", ownerId: "owner_a", kind: "approval",
      title: "Matrix OS", body: "Your agent needs approval", target: { type: "chat", chatId: "chat_attention" },
      sound: false, timeSensitive: false, expiresAt: new Date(now + 60_000).toISOString() });
    expect(JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)).toEqual([{
      to: "token_owner", title: "Matrix OS", body: "Your agent needs approval", sound: null,
      data: { v: 1, notificationId: "11111111-2222-4333-8444-555555555555", handle: "test-computer", target: { type: "chat", chatId: "chat_attention" } },
      channelId: "attention", interruptionLevel: "active", collapseId: "11111111-2222-4333-8444-555555555555", priority: "high", ttl: 60,
    }]);
    expect(fetchSpy.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("reports canonical transport failure for durable retry and refuses a foreign owner", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("unavailable", { status: 503 }));
    const push = adapter({ handle: "test-computer", ownerId: "owner_a" });
    await push.registerToken("token_owner", "android", "owner_a");
    const notification = { id: "11111111-2222-4333-8444-555555555555", ownerId: "owner_a", kind: "question" as const,
      title: "Matrix OS", body: "Your agent has a question", target: { type: "chat" as const, chatId: "chat_attention" },
      sound: true, timeSensitive: true, expiresAt: new Date(now + 60_000).toISOString() };
    await expect(push.sendAttention(notification)).rejects.toThrow("Push transport unavailable");
    await expect(push.sendAttention({ ...notification, ownerId: "owner_b" })).rejects.toThrow("Push owner unavailable");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("retries only failed devices after a partial ticket response, including after adapter restart", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ status: "ok" }, { status: "error", details: { error: "MessageRateExceeded" } }] })))
      .mockResolvedValue(expoOk());
    await createNotificationRepository(db, "owner_a").insert({ ref: "activity_partial", chatId: "chat_attention", runId: "run_partial",
      kind: "approval", source: "canonical_chat", dedupeKey: "run_partial:approval:one", createdAt: new Date(now), expiresAt: new Date(now + 60_000) });
    const event = await db.selectFrom("notification_events").select("id").executeTakeFirstOrThrow();
    const options = { handle: "test-computer", ownerId: "owner_a", attentionReceipts: createPushDeliveryReceipts(db) };
    const push = adapter(options);
    await push.registerToken("token_a", "android", "owner_a"); await push.registerToken("token_b", "ios", "owner_a");
    const notification = { id: event.id, ownerId: "owner_a", kind: "approval" as const, title: "Matrix OS", body: "Your agent needs approval",
      target: { type: "chat" as const, chatId: "chat_attention" }, sound: true, timeSensitive: false, expiresAt: new Date(now + 60_000).toISOString() };
    await expect(push.sendAttention(notification)).rejects.toThrow("Push transport unavailable");
    const restarted = adapter({ ...options, attentionReceipts: createPushDeliveryReceipts(db) });
    await restarted.sendAttention(notification);
    const second = JSON.parse(fetchSpy.mock.calls[1][1]?.body as string);
    expect(second.map((message: { to: string }) => message.to)).toEqual(["token_a"]);
    const receipts = await db.selectFrom("notification_attempts").select("device_id").execute();
    expect(receipts).toHaveLength(2);
    expect(JSON.stringify(receipts)).not.toContain("token_");
    const receiptStore = createPushDeliveryReceipts(db);
    expect(await receiptStore.delivered(event.id, "owner_b")).toEqual([]);
    await expect(receiptStore.remember(event.id, "owner_b", ["a".repeat(64)])).rejects.toThrow("Notification delivery unavailable");
    await Promise.all([receiptStore.remember(event.id, "owner_a", [receipts[0]!.device_id!]),
      createPushDeliveryReceipts(db).remember(event.id, "owner_a", [receipts[0]!.device_id!])]);
    expect(await db.selectFrom("notification_attempts").select("id").execute()).toHaveLength(2);
  });

  it("returns a capacity deadline when the local send window is full", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => expoOk());
    const push = adapter({ handle: "test-computer", ownerId: "owner_a" });
    await push.registerToken("token_owner", "ios", "owner_a");
    for (let index = 0; index < 30; index++) await push.send({ channelId: "push", chatId: "coding-agents", text: "Agent needs approval", ownerId: "owner_a" });
    await expect(push.sendAttention({ id: "11111111-2222-4333-8444-555555555555", ownerId: "owner_a", kind: "approval",
      title: "Matrix OS", body: "Your agent needs approval", target: { type: "chat", chatId: "chat_attention" }, sound: true,
      timeSensitive: false, expiresAt: new Date(now + 120_000).toISOString() })).rejects.toMatchObject({ name: "NotificationDeferredError", retryAt: now + 60_001 });
  });

  it("creates the version table under the schema lock, so gateways starting together cannot race on it", async () => {
    const fresh = await createTestPGlite();
    const statements: string[] = [];
    const logged = new Kysely<NotificationDatabase>({
      dialect: fresh.dialect,
      log: (event) => { statements.push(event.query.sql.replace(/\s+/g, " ").trim()); },
    });
    try {
      expect(await bootstrapNotificationDatabase(logged)).toEqual({ applied: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] });
    } finally {
      await logged.destroy();
    }
    const lock = statements.findIndex((statement) => statement.includes("pg_advisory_xact_lock"));
    const versionTable = statements.findIndex((statement) => statement.includes("CREATE TABLE IF NOT EXISTS notification_schema_migrations"));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(versionTable).toBeGreaterThan(lock);
  });

  it("delivers to a token registered before a gateway restart", async () => {
    const beforeRestart = adapter({ handle: "alice" });
    await beforeRestart.registerToken("ExponentPushToken[before-restart]", "ios", "owner_a");
    await beforeRestart.stop();
    beforeRestart.dispose();

    // A restart is a new process: the schema bootstrap runs again and a new adapter reads the same database.
    expect(await bootstrapNotificationDatabase(db)).toEqual({ applied: [] });
    const afterRestart = adapter({ tokens: createPushTokenStore(db), handle: "alice" });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => expoOk());

    await afterRestart.send({ channelId: "push", chatId: "coding-agents", ownerId: "owner_a", text: "Agent needs approval." });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(sentMessages(fetchSpy).map((message) => message.to)).toEqual(["ExponentPushToken[before-restart]"]);
  });

  it("names this computer in every push, after the metadata so callers cannot override it", async () => {
    const push = adapter({ handle: "alice" });
    await push.registerToken("ExponentPushToken[phone]", "ios", "owner_a");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => expoOk());

    await push.send({
      channelId: "push",
      chatId: "coding-agents",
      ownerId: "owner_a",
      text: "Agent needs approval.",
      metadata: { category: "agent", threadId: "thread_push_attention", handle: "mallory" },
    });
    await push.send({ channelId: "push", chatId: "coding-agents", ownerId: "owner_a", text: "Done." });

    expect(sentMessages(fetchSpy, 0)[0].data).toEqual({
      category: "agent",
      threadId: "thread_push_attention",
      type: "message",
      chatId: "coding-agents",
      handle: "alice",
    });
    expect(sentMessages(fetchSpy, 1)[0].data).toEqual({ type: "message", chatId: "coding-agents", handle: "alice" });
  });

  it("leaves the handle out when MATRIX_HANDLE is unset or not a computer handle", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => expoOk());
    for (const handle of [undefined, "", "Not A Handle"]) {
      const push = adapter({ handle });
      await push.registerToken("ExponentPushToken[phone]", "ios", "owner_a");
      await push.send({
        channelId: "push", chatId: "coding-agents", ownerId: "owner_a", text: "Done.",
        metadata: { category: "agent", handle: "mallory" },
      });
    }

    for (let call = 0; call < 3; call += 1) {
      expect(sentMessages(fetchSpy, call)[0].data).toEqual({ category: "agent", type: "message", chatId: "coding-agents" });
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0])).not.toContain("Not A Handle");
  });

  it("keeps at most 16 tokens per owner, evicting the least recently seen, without touching other owners", async () => {
    const push = adapter();
    await push.registerToken("ExponentPushToken[other-owner]", "ios", "owner_b");
    for (let i = 0; i < 17; i += 1) {
      now += 1_000;
      await push.registerToken(`ExponentPushToken[device-${String(i).padStart(2, "0")}]`, "ios", "owner_a");
    }

    const tokens = await storedTokens();
    expect(tokens.filter((row) => row.owner_id === "owner_a")).toHaveLength(16);
    expect(tokens.map((row) => row.token)).not.toContain("ExponentPushToken[device-00]");
    expect(tokens.map((row) => row.token)).toContain("ExponentPushToken[device-16]");
    expect(tokens).toContainEqual({ token: "ExponentPushToken[other-owner]", owner_id: "owner_b", platform: "ios" });
  });

  it("refreshes a re-registered token instead of evicting it as the oldest", async () => {
    const push = adapter({ maxRegisteredTokens: 2 });
    await push.registerToken("ExponentPushToken[first]", "ios", "owner_a");
    now += 1_000;
    await push.registerToken("ExponentPushToken[second]", "ios", "owner_a");
    now += 1_000;
    await push.registerToken("ExponentPushToken[first]", "android", "owner_a");
    now += 1_000;
    await push.registerToken("ExponentPushToken[third]", "ios", "owner_a");

    expect(await storedTokens()).toEqual([
      { token: "ExponentPushToken[first]", owner_id: "owner_a", platform: "android" },
      { token: "ExponentPushToken[third]", owner_id: "owner_a", platform: "ios" },
    ]);
  });

  it("moves a token to the owner who registered it last, and only that owner can remove it", async () => {
    const push = adapter();
    await push.registerToken("ExponentPushToken[shared]", "ios", "owner_a");
    await push.registerToken("ExponentPushToken[shared]", "ios", "owner_b");
    expect(await storedTokens()).toEqual([{ token: "ExponentPushToken[shared]", owner_id: "owner_b", platform: "ios" }]);

    await push.removeToken("ExponentPushToken[shared]", "owner_a");
    expect(await storedTokens()).toHaveLength(1);
    await push.removeToken("ExponentPushToken[shared]", "owner_b");
    expect(await storedTokens()).toEqual([]);
  });

  it("holds the cap and one row per token under concurrent registration", async () => {
    const push = adapter();
    await Promise.all([
      ...Array.from({ length: 24 }, (_, i) => push.registerToken(`ExponentPushToken[burst-${i}]`, "ios", "owner_a")),
      ...Array.from({ length: 8 }, () => push.registerToken("ExponentPushToken[repeat]", "android", "owner_c")),
    ]);

    const tokens = await storedTokens();
    expect(tokens.filter((row) => row.owner_id === "owner_a")).toHaveLength(16);
    expect(tokens.filter((row) => row.token === "ExponentPushToken[repeat]")).toHaveLength(1);
  });

  it("does not push to tokens unseen for 30 days", async () => {
    const push = adapter();
    await push.registerToken("ExponentPushToken[stale]", "ios", "owner_a");
    now += 2 * DAY_MS;
    await push.registerToken("ExponentPushToken[fresh]", "ios", "owner_a");
    now += 29 * DAY_MS;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => expoOk());

    await push.send({ channelId: "push", chatId: "coding-agents", ownerId: "owner_a", text: "Done." });

    expect(sentMessages(fetchSpy).map((message) => message.to)).toEqual(["ExponentPushToken[fresh]"]);
  });

  it("sweeps tokens unseen for 30 days every hour and stops sweeping once disposed", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const sweep = vi.spyOn(store, "deleteUnseenBefore");
    const push = adapter();
    await push.registerToken("ExponentPushToken[stale]", "ios", "owner_a");
    now += 2 * DAY_MS;
    await push.registerToken("ExponentPushToken[fresh]", "ios", "owner_a");
    now += 29 * DAY_MS;

    vi.advanceTimersByTime(HOUR_MS);
    await vi.waitFor(async () => expect((await storedTokens()).map((row) => row.token)).toEqual(["ExponentPushToken[fresh]"]));
    expect(sweep).toHaveBeenCalledWith(new Date(now - 30 * DAY_MS));

    push.dispose();
    vi.advanceTimersByTime(3 * HOUR_MS);
    expect(sweep).toHaveBeenCalledTimes(1);
  });

  it("keeps stored tokens when the channel stops", async () => {
    const push = adapter();
    await push.registerToken("ExponentPushToken[phone]", "ios", "owner_a");
    await push.stop();
    expect(await storedTokens()).toHaveLength(1);
  });

  it("deletes a token Expo reports as DeviceNotRegistered", async () => {
    const push = adapter();
    await push.registerToken("ExponentPushToken[gone]", "ios", "owner_a");
    now += 1_000;
    await push.registerToken("ExponentPushToken[alive]", "ios", "owner_a");
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({
      data: [
        { id: "1", status: "ok" },
        { status: "error", message: "not registered", details: { error: "DeviceNotRegistered" } },
      ],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));

    await push.send({ channelId: "push", chatId: "coding-agents", ownerId: "owner_a", text: "Done." });

    expect((await storedTokens()).map((row) => row.token)).toEqual(["ExponentPushToken[alive]"]);
  });

  it("sends owner-scoped pushes only to that owner's newest tokens, within the fanout cap", async () => {
    const push = adapter({ maxFanoutTokens: 2 });
    for (const token of ["one", "two", "three"]) {
      now += 1_000;
      await push.registerToken(`ExponentPushToken[${token}]`, "ios", "owner_a");
    }
    await push.registerToken("ExponentPushToken[other-owner]", "ios", "owner_b");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => expoOk(2));

    await push.send({ channelId: "push", chatId: "coding-agents", ownerId: "owner_a", text: "Done." });

    expect(sentMessages(fetchSpy).map((message) => message.to)).toEqual(["ExponentPushToken[three]", "ExponentPushToken[two]"]);
  });

  it("sends a push that names no owner only to this computer owner's tokens", async () => {
    const push = adapter({ ownerId: "owner_a" });
    await push.registerToken("ExponentPushToken[owner-a]", "ios", "owner_a");
    await push.registerToken("ExponentPushToken[owner-b]", "ios", "owner_b");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => expoOk());

    await push.send({ channelId: "push", chatId: "daily-summary", text: "Your daily summary is ready." });

    expect(sentMessages(fetchSpy).map((message) => message.to)).toEqual(["ExponentPushToken[owner-a]"]);
  });

  it.each([
    ["is not configured", undefined],
    ["is not a valid user id", "owner a/../b"],
  ])("sends a push that names no owner to nobody when this computer's owner %s", async (_case, ownerId) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const push = adapter({ ownerId });
    await push.registerToken("ExponentPushToken[owner-a]", "ios", "owner_a");
    await push.registerToken("ExponentPushToken[owner-b]", "ios", "owner_b");
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await push.send({ channelId: "push", chatId: "daily-summary", text: "Your daily summary is ready." });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("names no owner"));
  });

  it("calls the Expo Push API with a timeout and truncates long bodies", async () => {
    const push = adapter();
    await push.registerToken("ExponentPushToken[test]", "ios", "owner_a");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => expoOk());

    await push.send({ channelId: "push", chatId: "chat1", ownerId: "owner_a", text: "x".repeat(300) });

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("https://exp.host/--/api/v2/push/send");
    expect(init?.method).toBe("POST");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const [message] = sentMessages(fetchSpy);
    expect(message.title).toBe("Matrix OS");
    expect(message.body.length).toBeLessThanOrEqual(200);
    expect(message.body.endsWith("...")).toBe(true);
  });

  it("drops unsafe reply metadata before calling the Expo Push API", async () => {
    const push = adapter();
    await push.registerToken("ExponentPushToken[test]", "ios", "owner_a");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => expoOk());

    await push.send({
      channelId: "push",
      chatId: "coding-agents",
      ownerId: "owner_a",
      text: "Agent needs approval.",
      metadata: { category: "agent", unsafe: "/home/matrix/secret".repeat(20), nested: { raw: "value" }, "bad key": "value" },
    });

    expect(sentMessages(fetchSpy)[0].data).toEqual({ chatId: "coding-agents", type: "message" });
  });

  it("does not call Expo when the owner has no tokens", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await adapter().send({ channelId: "push", chatId: "test", ownerId: "owner_a", text: "Hello" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("uses the injected clock for push rate limiting", async () => {
    const push = adapter();
    await push.registerToken("ExponentPushToken[owner-a]", "ios", "owner_a");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => expoOk());
    const reply = { channelId: "push" as const, chatId: "coding-agents", ownerId: "owner_a", text: "Agent needs approval." };

    for (let i = 0; i < 31; i += 1) await push.send(reply);
    expect(fetchSpy).toHaveBeenCalledTimes(30);

    now += 60_001;
    await push.send(reply);
    expect(fetchSpy).toHaveBeenCalledTimes(31);
  });

  it("treats a missing owner database as misconfiguration, not as having no tokens", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const push = adapter({ tokens: null });

    await expect(push.registerToken("ExponentPushToken[phone]", "ios", "owner_a")).rejects.toBeInstanceOf(PushTokenStorageUnavailableError);
    await expect(push.removeToken("ExponentPushToken[phone]", "owner_a")).rejects.toBeInstanceOf(PushTokenStorageUnavailableError);
    await push.send({ channelId: "push", chatId: "coding-agents", ownerId: "owner_a", text: "Done." });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Owner database unavailable"));
  });
});
