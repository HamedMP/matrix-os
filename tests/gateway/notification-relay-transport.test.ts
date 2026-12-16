import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely } from "kysely";
import { createPushAdapter, type PushAdapter } from "../../packages/gateway/src/channels/push.js";
import { createPushTokenStore } from "../../packages/gateway/src/notifications/push-tokens.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../packages/gateway/src/notifications/schema.js";
import { createPushDeliveryReceipts } from "../../packages/gateway/src/notifications/delivery-receipts.js";
import { createNotificationRepository } from "../../packages/gateway/src/notifications/repository.js";
import { createNotificationDismissalWorker } from "../../packages/gateway/src/notifications/dismissal-worker.js";
import { NotificationDeferredError, NotificationPermanentError, type AttentionPush, type NotificationTransport }
  from "../../packages/gateway/src/notifications/copy.js";
import { createPlatformRelayClient, NotificationTransportConfigError, resolveNotificationTransportSelection }
  from "../../packages/gateway/src/notifications/relay-client.js";
import { createRelayNotificationTransport } from "../../packages/gateway/src/notifications/relay-transport.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { createRealCollaborationTestDatabase } from "./collaboration-test-support.js";
import { interceptExpo, phoneHash, RELAY_BEARER, RELAY_HANDLE, startFakeRelay } from "./notification-relay-support.js";

const OWNER = "owner_relay";
const PHONE_A = { identity: "phone-a-private-identity", token: "ExponentPushToken[phone_a_delivery_token]" };
const PHONE_B = { identity: "phone-b-private-identity", token: "ExponentPushToken[phone_b_delivery_token]" };
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

describe("platform relay transport (spec 652 C4)", () => {
  let db: Kysely<NotificationDatabase>;
  let cleanup: () => Promise<void>;
  let relay: Awaited<ReturnType<typeof startFakeRelay>>;
  let expo: ReturnType<typeof interceptExpo>;
  let push: PushAdapter;
  let transport: NotificationTransport;
  let now: number;
  const allow = async () => true;

  function relayTransport(timeoutMs = 2_000) {
    const client = createPlatformRelayClient({ platformUrl: new URL(relay.url), handle: RELAY_HANDLE, token: RELAY_BEARER,
      now: () => now, sleep: async () => undefined, timeoutMs });
    return createRelayNotificationTransport({ ownerId: OWNER, push, receipts: createPushDeliveryReceipts(db), relay: client,
      badge: async () => 3, runtimeSlot: "primary", now: () => now });
  }

  async function event(kind: AttentionPush["kind"] = "approval", chatId = "chat_relay") {
    await createNotificationRepository(db, OWNER).insert({ ref: `activity_${kind}`, chatId, runId: "run_relay", kind,
      source: "canonical_chat", dedupeKey: `run_relay:${kind}:${chatId}`, createdAt: new Date(now), expiresAt: new Date(now + 600_000) });
    const row = await db.selectFrom("notification_events").select("id").where("dedupe_key", "=", `run_relay:${kind}:${chatId}`)
      .executeTakeFirstOrThrow();
    return { id: row.id, ownerId: OWNER, kind, title: "Matrix OS", body: "Your agent needs approval",
      target: { type: "chat" as const, chatId }, sound: true, timeSensitive: false, expiresAt: new Date(now + 600_000).toISOString() };
  }

  beforeEach(async () => {
    if (process.env.MATRIX_TEST_POSTGRES_URL) {
      const fixture = await createRealCollaborationTestDatabase();
      db = fixture.db as unknown as Kysely<NotificationDatabase>;
      cleanup = fixture.destroy;
    } else {
      const pglite = await createTestPGlite();
      db = new Kysely<NotificationDatabase>({ dialect: pglite.dialect });
      cleanup = () => db.destroy();
    }
    await bootstrapNotificationDatabase(db);
    now = Date.now() + 1_000;
    relay = await startFakeRelay();
    expo = interceptExpo();
    push = createPushAdapter({ tokens: createPushTokenStore(db), handle: RELAY_HANDLE, runtimeSlot: "primary", ownerId: OWNER,
      now: () => now, attentionReceipts: createPushDeliveryReceipts(db) });
    await push.registerToken(PHONE_A.token, "ios", OWNER, PHONE_A.identity);
    await push.registerToken(PHONE_B.token, "android", OWNER, PHONE_B.identity);
    transport = relayTransport();
  });

  afterEach(async () => {
    push.dispose();
    vi.restoreAllMocks();
    await relay.close();
    await cleanup();
  });

  it("relays to the listed phones and sends directly only to the unmatched one (AC-20)", async () => {
    const notification = await event();
    relay.reply({ status: 202, body: { contract: 2, accepted: 1, unmatched: [phoneHash(PHONE_B.identity)] } });
    await transport.send(notification, allow);

    expect(relay.requests).toHaveLength(1);
    const [request] = relay.requests;
    expect(request).toMatchObject({ method: "POST", path: `/internal/containers/${RELAY_HANDLE}/notifications/push` });
    expect(request!.headers.authorization).toBe(`Bearer ${RELAY_BEARER}`);
    expect({ ...request!.body, phones: (request!.body.phones as string[]).toSorted() }).toEqual({
      eventId: notification.id, kind: "approval", title: "Matrix OS", body: "Your agent needs approval",
      target: { type: "chat", chatId: "chat_relay" }, collapseKey: notification.id, urgency: "normal", badge: 3,
      expiresAt: notification.expiresAt, sound: true, runtimeSlot: "primary",
      phones: [phoneHash(PHONE_A.identity), phoneHash(PHONE_B.identity)].toSorted(),
    });
    const wire = JSON.stringify(request!.body);
    for (const secret of [PHONE_A.identity, PHONE_A.token, PHONE_B.identity, PHONE_B.token]) expect(wire).not.toContain(secret);

    expect(expo.batches).toHaveLength(1);
    expect(expo.messages().map(message => message.to)).toEqual([PHONE_B.token]);
    expect(expo.messages()[0]).toMatchObject({ badge: 3, data: { v: 1, notificationId: notification.id, handle: RELAY_HANDLE,
      runtimeSlot: "primary" } });

    // A retry of the same event lists nobody: both phones hold receipts, so nothing is sent twice.
    await transport.send(notification, allow);
    expect(relay.requests).toHaveLength(1);
    expect(expo.batches).toHaveLength(1);
    expect((await createPushDeliveryReceipts(db).delivered(notification.id, OWNER)).toSorted())
      .toEqual([tokenHash(PHONE_A.token), tokenHash(PHONE_B.token)].toSorted());
  });

  it("sends nothing directly on an answer without the ownership contract, like the C3 platform's (AC-21)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const notification = await event();
    // That platform listed every phone outside the owner's own devices as unmatched, another account's included.
    relay.reply({ status: 202, body: { accepted: 1, unmatched: [phoneHash(PHONE_B.identity)] } });
    await expect(transport.send(notification, allow)).resolves.toBeUndefined();

    expect(relay.requests).toHaveLength(1);
    expect(expo.batches).toHaveLength(0);
    // Only the phone the platform reached holds a receipt.
    expect(await createPushDeliveryReceipts(db).delivered(notification.id, OWNER)).toEqual([tokenHash(PHONE_A.token)]);
    expect(JSON.stringify(warn.mock.calls)).toContain("ownership");
  });

  it("carries the owner's sound and Time Sensitive choices that the direct message uses", async () => {
    const notification = { ...await event("question"), sound: false, timeSensitive: true, body: "Your agent has a question" };
    relay.reply({ status: 202, body: { contract: 2, accepted: 2, unmatched: [] } });
    await transport.send(notification, allow);
    expect(relay.requests[0]!.body).toMatchObject({ kind: "question", sound: false, urgency: "high", collapseKey: notification.id });
    expect(expo.batches).toHaveLength(0);
  });

  it.each([
    ["HTTP 503", () => relay.otherwise({ status: 503 })],
    ["a timeout", () => { relay.otherwise({ status: 202, hang: true }); transport = relayTransport(50); }],
  ])("waits a minute with no direct send after %s outlasts the retries (AC-21)", async (_label, arrange) => {
    arrange();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const notification = await event();
    const failure = transport.send(notification, allow);
    await expect(failure).rejects.toBeInstanceOf(NotificationDeferredError);
    await expect(failure).rejects.toMatchObject({ retryAt: now + 60_000 });
    expect(relay.requests).toHaveLength(3);
    // No answer means no phone is verified: a phone may since be signed in to another account.
    expect(expo.batches).toHaveLength(0);
    const logged = JSON.stringify(warn.mock.calls);
    for (const secret of [PHONE_A.identity, PHONE_A.token, RELAY_BEARER]) expect(logged).not.toContain(secret);
  });

  it("waits a minute with no direct send when the platform cannot be reached", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    // Start the replacement first so the closed port cannot be handed back to it.
    const dead = relay, closed = relay.url;
    relay = await startFakeRelay();
    await dead.close();
    const client = createPlatformRelayClient({ platformUrl: new URL(closed), handle: RELAY_HANDLE, token: RELAY_BEARER,
      now: () => now, sleep: async () => undefined, timeoutMs: 1_000 });
    transport = createRelayNotificationTransport({ ownerId: OWNER, push, receipts: createPushDeliveryReceipts(db), relay: client,
      badge: async () => 0, now: () => now });
    await expect(transport.send(await event(), allow)).rejects.toMatchObject({ name: "NotificationDeferredError", retryAt: now + 60_000 });
    expect(expo.batches).toHaveLength(0);
  });

  it("defers a rate-limited relay push with no direct send and no retry inside the attempt", async () => {
    relay.reply({ status: 429, headers: { "retry-after": "30" }, body: { error: "rate_limited" } });
    const failure = transport.send(await event(), allow);
    await expect(failure).rejects.toBeInstanceOf(NotificationDeferredError);
    await expect(failure).rejects.toMatchObject({ retryAt: now + 30_000 });
    expect(relay.requests).toHaveLength(1);
    expect(expo.batches).toHaveLength(0);
  });

  it.each([401, 403])("waits a minute with no direct send when the platform refuses this computer (HTTP %i)", async status => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    relay.reply({ status, body: { error: "machine_not_running_detail" } });
    await expect(transport.send(await event(), allow)).rejects.toMatchObject({ name: "NotificationDeferredError", retryAt: now + 60_000 });
    // No retry inside the attempt: the platform holds no running record for this computer (or rejects its bearer) until it is back.
    expect(relay.requests).toHaveLength(1);
    expect(expo.batches).toHaveLength(0);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain(`HTTP ${status}`);
    for (const secret of ["machine_not_running_detail", RELAY_BEARER, PHONE_A.token]) expect(logged).not.toContain(secret);
  });

  it("caps the badge at 9999 on the relay and direct paths", async () => {
    transport = createRelayNotificationTransport({ ownerId: OWNER, push, receipts: createPushDeliveryReceipts(db),
      relay: createPlatformRelayClient({ platformUrl: new URL(relay.url), handle: RELAY_HANDLE, token: RELAY_BEARER,
        now: () => now, sleep: async () => undefined }),
      badge: async () => 12_345, now: () => now });
    relay.reply({ status: 202, body: { contract: 2, accepted: 1, unmatched: [phoneHash(PHONE_B.identity)] } });
    const notification = await event();
    await transport.send(notification, allow);
    expect(relay.requests[0]!.body.badge).toBe(9_999);
    expect(expo.messages()).toEqual([expect.objectContaining({ to: PHONE_B.token, badge: 9_999 })]);

    await push.sendAttention(await event("question"), 10_000, allow);
    expect(expo.messages().at(-1)).toMatchObject({ badge: 9_999 });
    await push.sendDismiss(OWNER, [{ tokenHash: tokenHash(PHONE_A.token), notificationId: notification.id }], 10_000);
    expect(expo.messages().at(-1)).toMatchObject({ to: PHONE_A.token, data: { type: "dismiss", badge: 9_999 } });
  });

  it.each([400, 404, 409, 413, 422])("treats a relay HTTP %i as permanent with no direct send", async status => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    relay.reply({ status, body: { error: "invalid_request" } });
    await expect(transport.send(await event(), allow)).rejects.toBeInstanceOf(NotificationPermanentError);
    expect(relay.requests).toHaveLength(1);
    expect(expo.batches).toHaveLength(0);
  });

  it("keeps an unreadable 202 retryable without sending directly", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    relay.reply({ status: 202, raw: "{\"accepted\":\"many\"}" });
    const failure = transport.send(await event(), allow);
    await expect(failure).rejects.toThrow("Push relay unavailable");
    await expect(failure).rejects.not.toBeInstanceOf(NotificationPermanentError);
    expect(relay.requests).toHaveLength(1);
    expect(expo.batches).toHaveLength(0);
  });

  it("never lists a phone switched off or never switched on for this computer (AC-19)", async () => {
    await push.removeToken(PHONE_B.identity, OWNER, PHONE_B.token);
    expect(await push.refreshToken("ExponentPushToken[phone_c_never_enabled]", "ios", OWNER, "phone-c-identity")).toBe(false);
    relay.otherwise({ status: 202, body: { contract: 2, accepted: 1, unmatched: [] } });
    const notification = await event();
    await transport.send(notification, allow);
    expect(relay.requests[0]!.body.phones).toEqual([phoneHash(PHONE_A.identity)]);

    await push.removeToken(PHONE_A.identity, OWNER, PHONE_A.token);
    await transport.send(await event("question"), allow);
    expect(relay.requests).toHaveLength(1);
    expect(expo.batches).toHaveLength(0);
  });

  it("makes no relay call once the claim fence or expiry stops the send", async () => {
    const notification = await event();
    await expect(transport.send(notification, async () => false)).resolves.toBe(false);
    await expect(transport.send({ ...notification, expiresAt: new Date(now - 1).toISOString() }, allow)).resolves.toBe(false);
    expect(relay.requests).toHaveLength(0);
    expect(expo.batches).toHaveLength(0);
  });

  it("collapses a long chat id to the same 64-character key on the relay and direct paths", async () => {
    const chatId = `chat_${"f".repeat(64)}`;
    const notification = { ...await event("reply_finished", chatId), body: "Your agent finished a reply" };
    relay.reply({ status: 202, body: { contract: 2, accepted: 1, unmatched: [phoneHash(PHONE_A.identity)] } });
    await transport.send(notification, allow);
    const collapseKey = createHash("sha256").update(chatId).digest("hex");
    expect(relay.requests[0]!.body.collapseKey).toBe(collapseKey);
    expect(expo.messages()).toEqual([expect.objectContaining({ to: PHONE_A.token, collapseId: collapseKey, channelId: "replies" })]);

    const shortChat = { ...await event("reply_finished", "chat_short"), body: "Your agent finished a reply" };
    await push.sendAttention(shortChat, 0, allow);
    expect(expo.messages().at(-1)).toMatchObject({ collapseId: "chat_short" });
  });

  describe("dismissals", () => {
    async function delivered() {
      const notification = await event();
      await createPushDeliveryReceipts(db).remember(notification.id, OWNER, [tokenHash(PHONE_A.token), tokenHash(PHONE_B.token)]);
      return { id: notification.id, deliveries: [PHONE_A, PHONE_B].map(phone => ({ tokenHash: tokenHash(phone.token), notificationId: notification.id })) };
    }

    it("relays a dismissal and dismisses directly only the unmatched phone", async () => {
      const { id, deliveries } = await delivered();
      relay.reply({ status: 202, body: { contract: 2, accepted: 1, unmatched: [phoneHash(PHONE_B.identity)] } });
      await expect(transport.dismiss!(deliveries)).resolves.toEqual([]);
      expect(relay.requests).toHaveLength(1);
      expect(relay.requests[0]!.path).toBe(`/internal/containers/${RELAY_HANDLE}/notifications/dismiss`);
      expect({ ...relay.requests[0]!.body, phones: (relay.requests[0]!.body.phones as string[]).toSorted() }).toEqual({
        eventIds: [id], badge: 3, runtimeSlot: "primary",
        phones: [phoneHash(PHONE_A.identity), phoneHash(PHONE_B.identity)].toSorted(),
      });
      expect(expo.messages()).toEqual([expect.objectContaining({ to: PHONE_B.token, contentAvailable: true,
        data: { v: 1, type: "dismiss", handle: RELAY_HANDLE, runtimeSlot: "primary", notificationIds: [id], badge: 3 } })]);
    });

    it("dismisses nothing directly on an answer without the ownership contract (AC-21)", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { deliveries } = await delivered();
      relay.reply({ status: 202, body: { accepted: 1, unmatched: [phoneHash(PHONE_B.identity)] } });
      await expect(transport.dismiss!(deliveries)).resolves.toEqual([]);
      expect(relay.requests).toHaveLength(1);
      expect(expo.batches).toHaveLength(0);
    });

    it("waits a minute to dismiss, with no direct send, after relay failures", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { deliveries } = await delivered();
      relay.otherwise({ status: 502 });
      await expect(transport.dismiss!(deliveries)).rejects.toMatchObject({ name: "NotificationDeferredError", retryAt: now + 60_000 });
      expect(relay.requests).toHaveLength(3);
      expect(expo.batches).toHaveLength(0);
    });

    it.each([401, 403])("waits a minute to dismiss, with no direct send, when the platform refuses this computer (HTTP %i)", async status => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { deliveries } = await delivered();
      relay.reply({ status });
      await expect(transport.dismiss!(deliveries)).rejects.toMatchObject({ name: "NotificationDeferredError", retryAt: now + 60_000 });
      expect(relay.requests).toHaveLength(1);
      expect(expo.batches).toHaveLength(0);
    });

    it("defers a rate-limited dismissal and never sends it directly", async () => {
      const { deliveries } = await delivered();
      relay.reply({ status: 429 });
      await expect(transport.dismiss!(deliveries)).rejects.toMatchObject({ name: "NotificationDeferredError", retryAt: now + 60_000 });
      expect(expo.batches).toHaveLength(0);
    });

    it("stops retrying a dismissal the relay refuses, without a direct send", async () => {
      const warn = vi.fn();
      const { id } = await delivered();
      await db.updateTable("notification_events").set({ state: "resolved", resolved_at: new Date(now) }).where("id", "=", id).execute();
      relay.otherwise({ status: 400, body: { error: "invalid_request" } });
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const tick = createNotificationDismissalWorker({ db, ownerId: OWNER, now: () => now, send: transport.dismiss!, warn });
      await tick(); now += 60_000; await tick();
      expect(relay.requests).toHaveLength(1);
      expect(expo.batches).toHaveLength(0);
      expect(warn).toHaveBeenCalledOnce();
      const receipts = await db.selectFrom("notification_attempts").select(["dismiss_attempts", "dismissed_at", "dismiss_claim_token"])
        .where("event_id", "=", id).execute();
      expect(receipts).toEqual([0, 1].map(() => ({ dismiss_attempts: 3, dismissed_at: null, dismiss_claim_token: null })));
    });
  });
});

describe("notification transport selection", () => {
  const relayEnv = { MATRIX_NOTIFICATIONS_TRANSPORT: "relay", PLATFORM_INTERNAL_URL: "https://api.matrix-os.com",
    UPGRADE_TOKEN: RELAY_BEARER, MATRIX_HANDLE: RELAY_HANDLE, MATRIX_RUNTIME_SLOT: "primary" };

  it("defaults to the direct transport", () => {
    expect(resolveNotificationTransportSelection({})).toEqual({ kind: "direct" });
    expect(resolveNotificationTransportSelection({ MATRIX_NOTIFICATIONS_TRANSPORT: "direct", PLATFORM_INTERNAL_URL: "x" })).toEqual({ kind: "direct" });
  });

  it("selects the relay with the computer's platform credentials", () => {
    const selection = resolveNotificationTransportSelection(relayEnv);
    expect(selection).toMatchObject({ kind: "relay", handle: RELAY_HANDLE, token: RELAY_BEARER, runtimeSlot: "primary" });
    expect(selection.kind === "relay" && selection.platformUrl.origin).toBe("https://api.matrix-os.com");
    expect(resolveNotificationTransportSelection({ ...relayEnv, PLATFORM_INTERNAL_URL: "http://127.0.0.1:9000" }))
      .toMatchObject({ kind: "relay" });
  });

  it.each([
    ["no platform URL", { PLATFORM_INTERNAL_URL: undefined }],
    ["no bearer", { UPGRADE_TOKEN: undefined }],
    ["no handle", { MATRIX_HANDLE: undefined }],
    ["an invalid handle", { MATRIX_HANDLE: "Not A Handle" }],
    ["a plaintext remote platform", { PLATFORM_INTERNAL_URL: "http://api.matrix-os.com" }],
    ["platform URL credentials", { PLATFORM_INTERNAL_URL: "https://user:secret@api.matrix-os.com" }],
    ["an unknown transport", { MATRIX_NOTIFICATIONS_TRANSPORT: "relays" }],
  ])("fails closed on %s", (_label, override) => {
    expect(() => resolveNotificationTransportSelection({ ...relayEnv, ...override })).toThrow(NotificationTransportConfigError);
  });
});
