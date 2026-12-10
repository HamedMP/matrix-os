import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPushAdapter, type PushAdapter } from "../../../packages/gateway/src/channels/push.js";
import { createPushTokenStore } from "../../../packages/gateway/src/notifications/push-tokens.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../../packages/gateway/src/notifications/schema.js";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";

function expoOk(count: number): Response {
  return new Response(JSON.stringify({ data: Array.from({ length: count }, (_, i) => ({ id: String(i), status: "ok" })) }), { status: 200, headers: { "Content-Type": "application/json" } });
}

describe("push adapter decorator hook (spec 2794 mobile.decoratePush)", () => {
  let db: Kysely<NotificationDatabase>;
  let push: PushAdapter;
  const now = Date.UTC(2026, 11, 8);

  beforeEach(async () => {
    const pglite = await createTestPGlite();
    db = new Kysely<NotificationDatabase>({ dialect: pglite.dialect });
    await bootstrapNotificationDatabase(db);
    push = createPushAdapter({ tokens: createPushTokenStore(db), now: () => now, handle: "alice", ownerId: "owner_a" });
    await push.registerToken("new_app_device", "ios", "owner_a");
    await push.registerToken("old_app_device", "ios", "owner_a");
  });
  afterEach(async () => {
    push.dispose();
    vi.restoreAllMocks();
    await db.destroy();
  });

  const notification = {
    id: "11111111-2222-4333-8444-555555555555", ownerId: "owner_a", kind: "approval" as const, title: "Matrix OS",
    body: "ux-pass wants to edit 3 files", target: { type: "chat" as const, chatId: "chat_attention" },
    sound: true, timeSensitive: true, expiresAt: new Date(now + 60_000).toISOString(),
  };

  it("adds the category and action block only to the device the decorator decorates", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => expoOk(2));
    push.setDecorator(async ({ pushToken }) => (pushToken === "new_app_device"
      ? { categoryId: "matrix.approval", threadId: "alice:primary", mobileAction: { v: 1, approvalId: "apr_1", revision: 1, actionToken: "A".repeat(43), diffLines: 3 } }
      : { threadId: "alice:primary" }));
    await push.sendAttention(notification);
    const messages = JSON.parse(fetchSpy.mock.calls[0]![1]?.body as string) as Array<{ to: string; categoryId?: string; data: Record<string, unknown> }>;
    const byToken = Object.fromEntries(messages.map((m) => [m.to, m]));
    expect(byToken.new_app_device!.categoryId).toBe("matrix.approval");
    expect(byToken.new_app_device!.data.mobileAction).toMatchObject({ approvalId: "apr_1" });
    expect(byToken.new_app_device!.data.notificationId).toBe(notification.id);
    expect(byToken.old_app_device!.categoryId).toBeUndefined();
    expect(byToken.old_app_device!.data.mobileAction).toBeUndefined();
    // Expo's threadId (aps.thread-id) groups each computer's alerts on the Lock Screen (Greptile #4133).
    expect((byToken.new_app_device as { threadId?: string }).threadId).toBe("alice:primary");
    expect((byToken.old_app_device as { threadId?: string }).threadId).toBe("alice:primary");
  });

  it("sends plain pushes with no decorator", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => expoOk(2));
    await push.sendAttention(notification);
    const messages = JSON.parse(fetchSpy.mock.calls[0]![1]?.body as string) as Array<{ categoryId?: string; data: Record<string, unknown> }>;
    expect(messages.every((m) => m.categoryId === undefined && m.data.mobileAction === undefined)).toBe(true);
  });
});
