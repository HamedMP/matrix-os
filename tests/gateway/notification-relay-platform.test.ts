import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { Kysely, sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { consumePushRateWindow, deleteExpoPushDevice, pushDevicesView, type ExpoPushMessage }
  from "../../packages/platform/src/push-devices/index.js";
import { RELAY_SENDS_PER_MINUTE } from "../../packages/platform/src/push-devices/relay-routes.js";
import { createPushAdapter, type PushAdapter } from "../../packages/gateway/src/channels/push.js";
import { NotificationDeferredError, type AttentionPush, type NotificationTransport }
  from "../../packages/gateway/src/notifications/copy.js";
import { createPushDeliveryReceipts } from "../../packages/gateway/src/notifications/delivery-receipts.js";
import { createPushTokenStore } from "../../packages/gateway/src/notifications/push-tokens.js";
import { createPlatformRelayClient } from "../../packages/gateway/src/notifications/relay-client.js";
import { createRelayNotificationTransport } from "../../packages/gateway/src/notifications/relay-transport.js";
import { createNotificationRepository } from "../../packages/gateway/src/notifications/repository.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../packages/gateway/src/notifications/schema.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "../platform/platform-db-test-helper.js";
import { createFakeExpo, createRelayTestApp, expoToken, phoneHash, registerRelayPhone, relayBearer, seedRelayMachine,
  type FakeExpo } from "../platform/push-relay-support.js";
import { interceptExpo } from "./notification-relay-support.js";

// Spec 652 C3 + C4: the gateway's relay transport against the real platform app
// over HTTP. Outcomes protected: each enabled phone gets exactly one push for an
// event (relayed or direct, never both), phones the computer did not list and
// another owner's devices get nothing (AC-19), a phone another account holds or
// removed gets nothing relayed or direct (AC-21), phones no account holds fall back
// to one direct push (AC-20), an answer without the relay's ownership contract
// (the C3 platform's) sends nothing directly (AC-21), a 429, a 401 or 403, an exhausted 5xx and an Expo
// rate limit on a phone all wait and retry without a direct send, and a phone sees
// the same message whichever path carried it.

const T0 = new Date("2026-12-10T10:00:30.000Z");
const HANDLE = "alice";
const OWNER = "owner_alice_gateway";
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

/** A phone as both sides know it: the same Expo token and stable identity. */
const phone = (seed: string) => ({ seed, token: expoToken(seed), identity: `identity-${seed}`, hash: phoneHash(`identity-${seed}`) });
/** Enabled here and registered with the platform for this computer's owner: relayed. */
const BOTH = phone("both");
/** Enabled here, held by no account on the platform: unmatched, so one direct push. */
const GATEWAY_ONLY = phone("gateway");
/** Registered with the platform but never switched on for this computer: never listed. */
const PLATFORM_ONLY = phone("platform");
/** Registered on both sides, then switched off here: never listed. */
const SWITCHED_OFF = phone("off");
/** Enabled here, but on the platform it belongs to another owner (signed in there now): never a push from this computer. */
const OTHER_OWNER = phone("bob");

describe("gateway relay through the platform (spec 652 C3 + C4)", () => {
  let platformDb: PlatformDB;
  let fakeExpo: FakeExpo;
  let server: ServerType;
  let platformUrl: URL;
  let platformCalls: number;
  /** Rewrites the platform's answer, to stand in for an older platform build. */
  let platformReply: ((response: Response) => Promise<Response>) | undefined;
  let db: Kysely<NotificationDatabase>;
  let direct: ReturnType<typeof interceptExpo>;
  let push: PushAdapter;
  let transport: NotificationTransport;
  const allow = async () => true;

  async function event(kind: AttentionPush["kind"] = "approval", chatId = "chat_relay"): Promise<AttentionPush> {
    const repository = createNotificationRepository(db, OWNER);
    const dedupeKey = `run_relay:${kind}:${Math.random()}`;
    await repository.insert({ ref: `activity_${kind}`, chatId, runId: "run_relay", kind, source: "canonical_chat",
      dedupeKey, createdAt: T0, expiresAt: new Date(T0.getTime() + 600_000) });
    const row = await db.selectFrom("notification_events").select("id").where("dedupe_key", "=", dedupeKey).executeTakeFirstOrThrow();
    return { id: row.id, ownerId: OWNER, kind, title: "Matrix OS", body: "Your agent needs approval",
      target: { type: "chat", chatId }, sound: true, timeSensitive: true,
      expiresAt: new Date(T0.getTime() + 600_000).toISOString() };
  }

  async function platformSends() {
    return (await sql<{ event_id: string; handle: string; status: string; token: string }>`
      SELECT s.event_id, s.handle, s.status, d.token FROM push_sends s JOIN push_devices d ON d.id = s.device_id
      ORDER BY d.token`.execute(platformDb.kysely)).rows;
  }

  const relayedTo = () => fakeExpo.messages.map(message => message.to);
  const directTo = () => direct.messages().map(message => message.to).toSorted();
  function relayTransport(options: { token?: string; badge?: number } = {}): NotificationTransport {
    const relay = createPlatformRelayClient({ platformUrl, handle: HANDLE, token: options.token ?? relayBearer(HANDLE),
      sleep: async () => undefined, timeoutMs: 5_000 });
    return createRelayNotificationTransport({ ownerId: OWNER, push, receipts: createPushDeliveryReceipts(db), relay,
      badge: async () => options.badge ?? 4, runtimeSlot: "primary", now: () => Date.now() });
  }

  const withoutRecipient = ({ to: _to, ...message }: { to: string } & Record<string, unknown>) => message;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);

    platformCalls = 0;
    platformReply = undefined;
    ({ db: platformDb } = await createTestPlatformDb());
    fakeExpo = createFakeExpo();
    const app = createRelayTestApp(platformDb, fakeExpo);
    await seedRelayMachine(platformDb, HANDLE, "user_alice");
    await seedRelayMachine(platformDb, "bob", "user_bob");
    for (const { seed } of [BOTH, PLATFORM_ONLY, SWITCHED_OFF]) {
      await registerRelayPhone(platformDb, { clerkUserId: "user_alice", seed, at: T0 });
    }
    await registerRelayPhone(platformDb, { clerkUserId: "user_bob", seed: OTHER_OWNER.seed, at: T0 });
    server = await new Promise<ServerType>((resolve) => {
      const started = serve({ fetch: async (request) => {
        platformCalls += 1;
        const response = await app.fetch(request);
        return platformReply ? platformReply(response) : response;
      },
        hostname: "127.0.0.1", port: 0 }, () => resolve(started));
    });
    platformUrl = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);

    const pglite = await createTestPGlite();
    db = new Kysely<NotificationDatabase>({ dialect: pglite.dialect });
    await bootstrapNotificationDatabase(db);
    direct = interceptExpo();
    push = createPushAdapter({ tokens: createPushTokenStore(db), handle: HANDLE, runtimeSlot: "primary", ownerId: OWNER,
      now: () => Date.now(), attentionReceipts: createPushDeliveryReceipts(db) });
    for (const enabled of [BOTH, GATEWAY_ONLY, SWITCHED_OFF, OTHER_OWNER]) {
      await push.registerToken(enabled.token, "ios", OWNER, enabled.identity);
    }
    await push.removeToken(SWITCHED_OFF.token, OWNER);

    transport = relayTransport();
  });

  afterEach(async () => {
    push.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
    await new Promise<void>((resolve) => { server.close(() => resolve()); });
    await db.destroy();
    await destroyTestPlatformDb(platformDb);
  });

  it("reaches each enabled phone exactly once and nobody else (AC-19, AC-20, AC-21)", async () => {
    const notification = await event();
    await transport.send(notification, allow);

    // The platform reached only the listed phone it holds for this computer's owner.
    expect(relayedTo()).toEqual([BOTH.token]);
    expect(await platformSends()).toEqual([{ event_id: notification.id, handle: HANDLE, status: "accepted", token: BOTH.token }]);
    // Only the phone no account holds got a direct push; the one another owner holds got nothing.
    expect(directTo()).toEqual([GATEWAY_ONLY.token]);
    expect(direct.batches).toHaveLength(1);
    for (const silent of [PLATFORM_ONLY.token, SWITCHED_OFF.token, OTHER_OWNER.token]) {
      expect([...relayedTo(), ...directTo()]).not.toContain(silent);
    }

    // A phone sees the same message whichever path carried it.
    const directMessage = direct.messages().find(message => message.to === GATEWAY_ONLY.token)!;
    expect(withoutRecipient(fakeExpo.messages[0] as ExpoPushMessage & { to: string })).toEqual(withoutRecipient(directMessage));
    expect(directMessage).toMatchObject({ interruptionLevel: "time-sensitive", channelId: "attention", sound: "default", badge: 4,
      collapseId: notification.id, data: { v: 1, notificationId: notification.id, handle: HANDLE, runtimeSlot: "primary" } });

    // Every listed phone is settled in the journal, the other owner's too, so a retry lists nobody and calls nobody.
    expect((await createPushDeliveryReceipts(db).delivered(notification.id, OWNER)).toSorted())
      .toEqual([BOTH, GATEWAY_ONLY, OTHER_OWNER].map(({ token }) => tokenHash(token)).toSorted());
    await transport.send(notification, allow);
    expect(fakeExpo.sendRequests).toBe(1);
    expect(direct.batches).toHaveLength(1);
  });

  it("treats a repeated event id as a no-op at the platform", async () => {
    const notification = await event();
    await transport.send(notification, allow);
    // The gateway lost its journal entry after the platform accepted: it relays the same event again.
    await db.deleteFrom("notification_attempts").where("event_id", "=", notification.id)
      .where("device_id", "=", tokenHash(BOTH.token)).execute();
    await transport.send(notification, allow);

    expect(relayedTo()).toEqual([BOTH.token]);
    expect(await platformSends()).toHaveLength(1);
    expect(direct.batches).toHaveLength(1);
  });

  it("waits out a platform 429 without sending anything directly", async () => {
    for (let call = 0; call < RELAY_SENDS_PER_MINUTE; call += 1) {
      await consumePushRateWindow(pushDevicesView(platformDb), { scope: `push:${HANDLE}:minute`, limit: RELAY_SENDS_PER_MINUTE,
        windowMs: 60_000, now: T0 });
    }
    const notification = await event();

    const deferred = await transport.send(notification, allow).catch((error: unknown) => error);
    expect(deferred).toBeInstanceOf(NotificationDeferredError);
    // Retry-After runs to the end of the minute window: 30 seconds after T0.
    expect((deferred as NotificationDeferredError).retryAt).toBe(T0.getTime() + 30_000);
    expect(fakeExpo.sendRequests).toBe(0);
    expect(direct.batches).toHaveLength(0);
    expect(await platformSends()).toEqual([]);
  });

  it("waits out a phone Expo rate-limited, then reaches each phone once (no direct send meanwhile)", async () => {
    fakeExpo.ticket = () => ({ status: "error", message: "too many messages", details: { error: "MessageRateExceeded" } });
    const notification = await event();

    const deferred = await transport.send(notification, allow).catch((error: unknown) => error);
    expect(deferred).toBeInstanceOf(NotificationDeferredError);
    expect((deferred as NotificationDeferredError).retryAt).toBe(T0.getTime() + 30_000);
    expect(direct.batches).toHaveLength(0);
    expect(await platformSends()).toEqual([]);
    expect(await createPushDeliveryReceipts(db).delivered(notification.id, OWNER)).toEqual([]);

    fakeExpo.ticket = () => ({ status: "ok", id: "ticket-retry" });
    await transport.send(notification, allow);

    expect(relayedTo()).toEqual([BOTH.token, BOTH.token]);
    expect(await platformSends()).toEqual([{ event_id: notification.id, handle: HANDLE, status: "accepted", token: BOTH.token }]);
    expect(directTo()).toEqual([GATEWAY_ONLY.token]);
  });

  it("retries a brief platform outage before sending anything directly", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fakeExpo.failSends(1);
    const notification = await event();
    await transport.send(notification, allow);

    expect(fakeExpo.sendRequests).toBe(2);
    expect(relayedTo()).toEqual([BOTH.token]);
    expect(directTo()).toEqual([GATEWAY_ONLY.token]);
  });

  /** Without the platform's answer no phone is verified: the event waits a minute and nothing goes direct. */
  async function expectWaitWithoutDirectSend(notification: AttentionPush) {
    const deferred = await transport.send(notification, allow).catch((error: unknown) => error);
    expect(deferred).toBeInstanceOf(NotificationDeferredError);
    expect((deferred as NotificationDeferredError).retryAt).toBe(T0.getTime() + 60_000);
    expect(direct.batches).toHaveLength(0);
    expect(await platformSends()).toEqual([]);
    expect(await createPushDeliveryReceipts(db).delivered(notification.id, OWNER)).toEqual([]);
  }

  /** Once the platform answers again, each phone gets its one push and the other account's phone none. */
  async function expectRecoveredDelivery(notification: AttentionPush) {
    await transport.send(notification, allow);
    expect(await platformSends()).toEqual([{ event_id: notification.id, handle: HANDLE, status: "accepted", token: BOTH.token }]);
    expect(directTo()).toEqual([GATEWAY_ONLY.token]);
  }

  it("waits for the platform once its 5xx outlasts the retries, then reaches each phone once (AC-21)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    fakeExpo.failSends(3);
    const notification = await event();
    await expectWaitWithoutDirectSend(notification);
    expect(fakeExpo.sendRequests).toBe(3);

    await expectRecoveredDelivery(notification);
  });

  it("waits for the platform while it rejects the computer's bearer (401), then reaches each phone once (AC-21)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    transport = relayTransport({ token: relayBearer(HANDLE, "another-platform-secret-0123456789") });
    const notification = await event();
    await expectWaitWithoutDirectSend(notification);
    expect(platformCalls).toBe(1);
    expect(fakeExpo.sendRequests).toBe(0);
    expect(JSON.stringify(warn.mock.calls)).toContain("HTTP 401");

    transport = relayTransport();
    await expectRecoveredDelivery(notification);
  });

  it("waits for the platform while it has no running record for the computer (403), then reaches each phone once (AC-21)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await sql`UPDATE user_machines SET status = 'updating' WHERE handle = ${HANDLE}`.execute(platformDb.kysely);
    const notification = await event();
    await expectWaitWithoutDirectSend(notification);
    expect(platformCalls).toBe(1);
    expect(fakeExpo.sendRequests).toBe(0);

    await sql`UPDATE user_machines SET status = 'running' WHERE handle = ${HANDLE}`.execute(platformDb.kysely);
    await expectRecoveredDelivery(notification);
  });

  it("sends nothing to a phone whose new account turned push off while staying signed in (AC-21)", async () => {
    // Bob turned push off on his last computer: the platform removed his row, but this computer still lists the phone.
    await deleteExpoPushDevice(pushDevicesView(platformDb), "user_bob", OTHER_OWNER.token);
    const notification = await event();
    await transport.send(notification, allow);

    expect(relayedTo()).toEqual([BOTH.token]);
    expect(directTo()).toEqual([GATEWAY_ONLY.token]);
  });

  it("sends nothing directly on the C3 platform's answer, which has no ownership contract (AC-21)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    // That platform counted every listed phone outside the owner's own devices as unmatched,
    // the phone another account holds included.
    platformReply = async response => {
      const { accepted } = await response.json() as { accepted: number };
      return Response.json({ accepted, unmatched: [GATEWAY_ONLY.hash, OTHER_OWNER.hash] }, { status: response.status });
    };
    const notification = await event();
    await transport.send(notification, allow);

    expect(relayedTo()).toEqual([BOTH.token]);
    expect(directTo()).toEqual([]);
    expect(await createPushDeliveryReceipts(db).delivered(notification.id, OWNER)).toEqual([tokenHash(BOTH.token)]);
  });

  it("sends the same collapse id and capped badge on both paths for a chat id over 64 characters", async () => {
    const chatId = `chat_${"a1b2".repeat(16)}`;
    expect(chatId.length).toBeGreaterThan(64);
    transport = relayTransport({ badge: 12_345 });
    const notification = await event("reply_finished", chatId);
    await transport.send(notification, allow);

    expect(relayedTo()).toEqual([BOTH.token]);
    const directMessage = direct.messages().find(message => message.to === GATEWAY_ONLY.token)!;
    expect(withoutRecipient(fakeExpo.messages[0] as ExpoPushMessage & { to: string })).toEqual(withoutRecipient(directMessage));
    expect(directMessage).toMatchObject({ collapseId: tokenHash(chatId), badge: 9_999, channelId: "replies",
      data: { target: { type: "chat", chatId } } });
  });

  it("relays a dismissal to the platform's phone and dismisses directly only the phones no account holds", async () => {
    const notification = await event();
    await transport.send(notification, allow);
    const deliveries = [BOTH, GATEWAY_ONLY, OTHER_OWNER]
      .map(({ token }) => ({ tokenHash: tokenHash(token), notificationId: notification.id }));

    await expect(transport.dismiss!(deliveries)).resolves.toEqual([]);

    const relayedDismissals = fakeExpo.messages.slice(1);
    expect(relayedDismissals.map(message => message.to)).toEqual([BOTH.token]);
    const directDismissals = direct.batches.slice(1).flat();
    expect(directDismissals.map(message => message.to)).toEqual([GATEWAY_ONLY.token]);
    expect(withoutRecipient(relayedDismissals[0] as ExpoPushMessage & { to: string })).toEqual(withoutRecipient(directDismissals[0]!));
    expect(directDismissals[0]).toMatchObject({ contentAvailable: true,
      data: { v: 1, type: "dismiss", handle: HANDLE, runtimeSlot: "primary", notificationIds: [notification.id], badge: 4 } });
  });
});
