import { Hono } from "hono";
import { Kysely, sql } from "kysely";
import { afterEach, expect, it, vi } from "vitest";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { hasVerifiedRuntimeBearer, requireRequestPrincipal } from "../../packages/gateway/src/request-principal.js";
import { NotificationPresenceRegistry } from "../../packages/gateway/src/notifications/presence-registry.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../packages/gateway/src/notifications/schema.js";
import { issueSyncJwt } from "../../packages/platform/src/sync-jwt.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

afterEach(() => vi.unstubAllEnvs());

it("accepts the platform session query token on the notification socket path only", async () => {
  const secret = "notification-presence-test-secret-over-32";
  const userId = "user_notification_owner";
  const handle = "notifications-test";
  vi.stubEnv("PLATFORM_JWT_SECRET", secret);
  vi.stubEnv("MATRIX_HANDLE", handle);
  const { token } = await issueSyncJwt({ secret, clerkUserId: userId, handle,
    gatewayUrl: `https://${handle}.matrix-os.com` });
  const app = new Hono();
  app.use("*", authMiddleware("notification-test-runtime-secret"));
  app.get("/ws/notifications", c => c.json({ userId: requireRequestPrincipal(c).userId, verified: hasVerifiedRuntimeBearer(c) }));
  app.get("/api/notifications/devices", c => c.text("device data"));
  const authorized = await app.request(`/ws/notifications?token=${encodeURIComponent(token)}`, { headers: { Upgrade: "websocket" } });
  expect(authorized.status).toBe(200);
  expect(await authorized.json()).toEqual({ userId, verified: true });
  const wrongPath = await app.request(`/api/notifications/devices?token=${encodeURIComponent(token)}`);
  expect(wrongPath.status).toBe(401);
});

it("bootstraps the durable devices table and records the migration only once", async () => {
  const { dialect } = await createTestPGlite();
  const db = new Kysely<NotificationDatabase>({ dialect });
  try {
    expect((await bootstrapNotificationDatabase(db)).applied).toContain(8);
    const result = await sql<{ table: string | null }>`select to_regclass('notification_devices') as "table"`.execute(db);
    expect(result.rows).toEqual([{ table: "notification_devices" }]);
    expect(await bootstrapNotificationDatabase(db)).toEqual({ applied: [] });
  } finally {
    await db.destroy();
  }
});

it("retains a device while it is seen and trims the least recent device at the cap", async () => {
  const { createNotificationDeviceStore } = await import("../../packages/gateway/src/notifications/device-store.js");
  const { dialect } = await createTestPGlite();
  const db = new Kysely<NotificationDatabase>({ dialect });
  const hour = 60 * 60_000;
  let now = Date.UTC(2026, 8, 1);
  const store = createNotificationDeviceStore(db, "user_notification_owner", () => now);
  const register = (index: number) => store.register({ type: "hello", surface: "web", permission: "granted",
    appVersion: "1.0", deviceId: `test-notification-device-${index}` });
  try {
    await bootstrapNotificationDatabase(db);
    for (let index = 0; index < 32; index++) {
      expect(await register(index)).not.toBeNull();
      now += hour;
    }
    const add = await register(32);
    expect(add?.evicted.map(row => row.device_id)).toEqual(["test-notification-device-0"]);
    expect(await store.list()).toHaveLength(32);
    now += 90 * 24 * hour + 1;
    const retained = "test-notification-device-3";
    const swept = await store.sweep([retained]);
    expect((await store.list()).map(({ deviceId, lastSeenAt }) => ({ deviceId, lastSeenAt })))
      .toEqual([{ deviceId: retained, lastSeenAt: new Date(now).toISOString() }]);
    expect(swept.evicted).toHaveLength(31);
  } finally {
    await db.destroy();
  }
});

it("delivers to healthy peers before evicting a failed broadcast subscriber", () => {
  const ownerId = "user_notification_owner";
  const warn = vi.fn();
  const registry = new NotificationPresenceRegistry(ownerId, Date.now, warn);
  const order: string[] = [];
  const failed = { send: vi.fn<(text: string) => void>(), close: vi.fn(() => { order.push("cleanup"); }) };
  const healthy = { send: vi.fn<(text: string) => void>(), close: vi.fn() };
  const connect = (deviceId: string, socket: Parameters<typeof registry.accept>[0]) => {
    const id = registry.accept(socket);
    expect(id).toBeDefined();
    expect(registry.beginHello(id!, deviceId)).toBe(true);
    expect(registry.activate(id!, { deviceId, surface: "web", permission: "granted", enabled: true,
      label: "Web browser", appVersion: null, lastSeenAt: new Date().toISOString() })).toBe(true);
    return id!;
  };
  try {
    const failedId = connect("web-failed-device", failed);
    connect("web-healthy-device", healthy);
    const error = new Error("Synthetic socket send failure");
    failed.send.mockImplementationOnce(() => { throw error; });
    healthy.send.mockImplementationOnce(() => { order.push("delivery"); });

    registry.broadcast(ownerId, { type: "badge", count: 2 });

    expect(order).toEqual(["delivery", "cleanup"]);
    expect(healthy.send).toHaveBeenLastCalledWith(JSON.stringify({ type: "badge", count: 2 }));
    expect(failed.close).toHaveBeenCalledWith(1011, "Connection unavailable");
    expect(warn).toHaveBeenCalledWith("Notification socket send failed", error);
    expect(registry.send(ownerId, failedId, { type: "pong" })).toBe(false);
  } finally {
    registry.close();
  }
});
