import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely } from "kysely";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "@matrix-os/contracts";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createGatewayChatEventStream } from "../../packages/gateway/src/chat/gateway-event-stream.js";
import { createPushAdapter, type PushAdapter } from "../../packages/gateway/src/channels/push.js";
import { createPushTokenStore } from "../../packages/gateway/src/notifications/push-tokens.js";
import { createPushDeliveryReceipts } from "../../packages/gateway/src/notifications/delivery-receipts.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../packages/gateway/src/notifications/schema.js";
import type { NotificationPreferenceStore } from "../../packages/gateway/src/notifications/preferences-store.js";
import { NotificationTransportConfigError } from "../../packages/gateway/src/notifications/relay-client.js";
import { initializeCanonicalNotifications } from "../../packages/gateway/src/startup/notifications.js";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { createRealCollaborationTestDatabase } from "./collaboration-test-support.js";
import { interceptExpo, phoneHash, RELAY_BEARER, RELAY_HANDLE, startFakeRelay } from "./notification-relay-support.js";

const owner = { type: "personal" as const, ownerId: "owner_relay_router" };
const PHONE_A = { identity: "router-phone-a", token: "ExponentPushToken[router_phone_a_token]" };
const PHONE_B = { identity: "router-phone-b", token: "ExponentPushToken[router_phone_b_token]" };
const preferences = { load: async () => DEFAULT_NOTIFICATION_PREFERENCES } as unknown as NotificationPreferenceStore;

describe("notification router through the platform relay (spec 652 C4)", () => {
  let repository: ChatRepository;
  let db: Kysely<NotificationDatabase>;
  let cleanup: () => Promise<void>;
  let relay: Awaited<ReturnType<typeof startFakeRelay>>;
  let expo: ReturnType<typeof interceptExpo>;
  let push: PushAdapter;
  let router: ReturnType<typeof initializeCanonicalNotifications>;
  let stream: ReturnType<typeof createGatewayChatEventStream> | undefined;
  let now: number;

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
    now = Date.now() + 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    relay = await startFakeRelay();
    expo = interceptExpo();
    vi.stubEnv("MATRIX_USER_ID", owner.ownerId);
    vi.stubEnv("MATRIX_HANDLE", RELAY_HANDLE);
    vi.stubEnv("MATRIX_RUNTIME_SLOT", "primary");
    vi.stubEnv("MATRIX_NOTIFICATIONS_ROUTER", "on");
    vi.stubEnv("MATRIX_NOTIFICATIONS_TRANSPORT", "relay");
    vi.stubEnv("PLATFORM_INTERNAL_URL", relay.url);
    vi.stubEnv("UPGRADE_TOKEN", RELAY_BEARER);
    push = createPushAdapter({ tokens: createPushTokenStore(db), handle: RELAY_HANDLE, runtimeSlot: "primary",
      ownerId: owner.ownerId, attentionReceipts: createPushDeliveryReceipts(db) });
    await push.registerToken(PHONE_A.token, "ios", owner.ownerId, PHONE_A.identity);
    await push.registerToken(PHONE_B.token, "android", owner.ownerId, PHONE_B.identity);
  });

  afterEach(async () => {
    stream?.shutdown(); stream = undefined;
    await router?.close(); router = undefined;
    push.dispose();
    vi.restoreAllMocks(); vi.unstubAllEnvs();
    await relay.close();
    await cleanup();
  });

  function start() {
    router = initializeCanonicalNotifications({ db, push, preferences });
    stream = createGatewayChatEventStream({ repository, capture: vi.fn(), onChatEvent: input => router?.onChatEvent(input) });
  }

  async function requestApproval() {
    const { snapshot } = createCanonicalChatFixture("running");
    const chatId = snapshot.chat.id;
    await repository.create(owner, { id: chatId, clientRequestId: "req_relay_router", title: "Private chat title" });
    const { startedAt: _startedAt, ...run } = snapshot.runs[0]!;
    await repository.admitTurn(owner, { chatId, baseRevision: 0, message: snapshot.messages[0]!,
      turn: { ...snapshot.turns[0]!, status: "accepted" }, run: { ...run, status: "accepted" } });
    const ids = { chatId, runId: run.id };
    await repository.markRunRunning(owner, { ...ids, startedAt: new Date(now).toISOString() });
    await repository.appendRunActivities(owner, chatId, run.id, [{ ...ids, id: "activity_relay", occurredAt: new Date(now).toISOString(),
      type: "approval.requested", approvalId: "approval_relay", title: "Private approval", risk: "low",
      allowedDecisions: ["approve", "decline"] }]);
    await router!.flush();
    now += 15_000;
    return ids;
  }

  const eventRow = () => db.selectFrom("notification_events").select(["id", "state", "push_attempts", "phone_send_after"])
    .executeTakeFirstOrThrow();

  it("pushes once through the relay and directly only to the phone the platform does not know (AC-20)", async () => {
    start();
    const ids = await requestApproval();
    relay.reply({ status: 202, body: { contract: 2, accepted: 1, unmatched: [phoneHash(PHONE_B.identity)] } });
    await router!.tick();

    expect(relay.requests).toHaveLength(1);
    expect(relay.requests[0]).toMatchObject({ path: `/internal/containers/${RELAY_HANDLE}/notifications/push`,
      headers: { authorization: `Bearer ${RELAY_BEARER}` } });
    expect(relay.requests[0]!.body).toMatchObject({ kind: "approval", body: "Your agent needs approval",
      target: { type: "chat", chatId: ids.chatId }, urgency: "normal", sound: true, runtimeSlot: "primary" });
    expect(JSON.stringify(relay.requests[0]!.body)).not.toContain("Private approval");
    expect(expo.messages()).toEqual([expect.objectContaining({ to: PHONE_B.token, channelId: "attention",
      data: { v: 1, notificationId: (await eventRow()).id, handle: RELAY_HANDLE, runtimeSlot: "primary",
        target: { type: "chat", chatId: ids.chatId } } })]);
    expect(await eventRow()).toMatchObject({ state: "pushed", push_attempts: 0 });

    now += 60_000; await router!.tick();
    expect(relay.requests).toHaveLength(1);
    expect(expo.batches).toHaveLength(1);
  });

  it("keeps a rate-limited relay push open without a direct send or a spent attempt", async () => {
    start();
    await requestApproval();
    relay.reply({ status: 429, headers: { "retry-after": "30" } }, { status: 202, body: { contract: 2, accepted: 2, unmatched: [] } });
    await router!.tick();
    expect(await eventRow()).toMatchObject({ state: "open", push_attempts: 0, phone_send_after: new Date(now + 30_000) });
    expect(expo.batches).toHaveLength(0);

    now += 10_000; await router!.tick();
    expect(relay.requests).toHaveLength(1);
    now += 20_000; await router!.tick();
    expect(relay.requests).toHaveLength(2);
    expect(await eventRow()).toMatchObject({ state: "pushed", push_attempts: 0 });
    expect(expo.batches).toHaveLength(0);
  });

  it("fails a relay push the platform refuses, with no direct send and no retry", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    start();
    await requestApproval();
    relay.otherwise({ status: 400, body: { error: "invalid_request" } });
    await router!.tick();
    expect(await eventRow()).toMatchObject({ state: "failed" });
    const attempts = await db.selectFrom("notification_attempts").select(["outcome", "device_id"]).execute();
    expect(attempts).toEqual([{ outcome: "failed", device_id: null }]);
    now += 60_000; await router!.tick();
    expect(relay.requests).toHaveLength(1);
    expect(expo.batches).toHaveLength(0);
  });

  it("fails gateway startup when the relay is selected without its platform config", () => {
    vi.stubEnv("PLATFORM_INTERNAL_URL", undefined);
    expect(() => initializeCanonicalNotifications({ db, push, preferences })).toThrow(NotificationTransportConfigError);
    vi.stubEnv("PLATFORM_INTERNAL_URL", relay.url);
    vi.stubEnv("UPGRADE_TOKEN", "");
    expect(() => initializeCanonicalNotifications({ db, push, preferences })).toThrow(NotificationTransportConfigError);
    // A computer without owner Postgres keeps the legacy path, but a broken relay selection still fails.
    expect(() => initializeCanonicalNotifications({ db: null, push, preferences })).toThrow(NotificationTransportConfigError);
  });

  it("keeps the direct transport when the relay is not selected", async () => {
    vi.stubEnv("MATRIX_NOTIFICATIONS_TRANSPORT", undefined);
    start();
    await requestApproval();
    await router!.tick();
    expect(relay.requests).toHaveLength(0);
    expect(expo.messages().map(message => message.to).toSorted()).toEqual([PHONE_A.token, PHONE_B.token].toSorted());
  });
});
