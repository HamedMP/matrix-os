import { once } from "node:events";
import { rm } from "node:fs/promises";
import { Kysely } from "kysely";
import { afterEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../packages/gateway/src/notifications/schema.js";
import { issueSyncJwt } from "../../packages/platform/src/sync-jwt.js";
import { startTestGateway } from "../e2e/fixtures/gateway.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

// Keep the full gateway's route registration and middleware. The isolated test
// database replaces only the production connection supplied to this runtime.
const fixture = vi.hoisted(() => ({ db: null as Kysely<NotificationDatabase> | null }));
vi.mock("../../packages/gateway/src/notifications/presence-runtime.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/gateway/src/notifications/presence-runtime.js")>();
  return { ...original, createNotificationPresenceRuntime: (options: Parameters<typeof original.createNotificationPresenceRuntime>[0]) => (
    original.createNotificationPresenceRuntime({ ...options, db: fixture.db })
  ) };
});

afterEach(() => vi.unstubAllEnvs());

it("authenticates notification device routes and upgrades through the gateway entrypoint", async () => {
  const ownerId = "user_notification_owner";
  const handle = "notification-wiring";
  const runtimeToken = "local-notification-fixture-bearer";
  const secret = "notification-wiring-fixture-secret-over-32";
  const deviceId = "browser-notification-fixture";
  vi.stubEnv("DATABASE_URL", undefined);
  vi.stubEnv("MATRIX_USER_ID", ownerId);
  vi.stubEnv("MATRIX_CLERK_USER_ID", ownerId);
  vi.stubEnv("MATRIX_HANDLE", handle);
  vi.stubEnv("PLATFORM_JWT_SECRET", secret);
  vi.stubEnv("MATRIX_BIND_HOST", "127.0.0.1");
  const { dialect } = await createTestPGlite();
  const db = new Kysely<NotificationDatabase>({ dialect });
  fixture.db = db;
  let gateway: Awaited<ReturnType<typeof startTestGateway>> | undefined;
  let socket: WebSocket | undefined;
  try {
    await bootstrapNotificationDatabase(db);
    gateway = await startTestGateway({ authToken: runtimeToken });
    const base = gateway.url.replace("localhost", "127.0.0.1");
    const devices = "/api/notifications/devices";
    const headers = { Authorization: `Bearer ${runtimeToken}`, "Content-Type": "application/json" };
    const list = await gateway.request(devices, { headers });
    expect(list.status).toBe(200);
    await expect(list.json()).resolves.toEqual({ devices: [] });
    expect((await gateway.request(devices)).status).toBe(401);

    const issue = (subject: string) => issueSyncJwt({ secret, clerkUserId: subject, handle, gatewayUrl: base });
    const foreign = { Authorization: `Bearer ${(await issue("user_notification_other")).token}` };
    expect((await gateway.request(devices, { headers: foreign })).status).toBe(403);
    const socketPath = "/ws/notifications";
    const upgrade = { Upgrade: "websocket" };
    expect((await gateway.request(socketPath, { headers: upgrade })).status).toBe(401);
    expect((await gateway.request(socketPath, { headers: { ...upgrade, ...foreign } })).status).toBe(403);
    const address = new URL(socketPath, base.replace("http:", "ws:"));
    address.searchParams.set("token", (await issue(ownerId)).token);
    socket = new WebSocket(address, { handshakeTimeout: 2500 });
    await once(socket, "open");
    const ready = once(socket, "message", { signal: AbortSignal.timeout(2500) });
    socket.send(JSON.stringify({ type: "hello", deviceId, surface: "web", permission: "default", appVersion: "1.0" }));
    expect(JSON.parse(String((await ready)[0]))).toEqual({ type: "ready" });

    const patch = await gateway.request(`${devices}/${deviceId}`, {
      method: "PATCH", headers, body: JSON.stringify({ enabled: false }),
    });
    expect(patch.status).toBe(200);
    await expect(patch.json()).resolves.toMatchObject({ device: { deviceId, enabled: false } });
    await expect((await gateway.request(devices, { headers })).json()).resolves.toMatchObject({
      devices: [{ deviceId, enabled: false, surface: "web" }],
    });
    expect((await gateway.request(`${devices}/${deviceId}`, {
      method: "PATCH", headers: { ...headers, ...foreign }, body: JSON.stringify({ enabled: true }),
    })).status).toBe(403);
  } finally {
    socket?.terminate();
    try {
      await gateway?.close();
    } finally {
      if (gateway) await rm(gateway.homePath, { recursive: true, force: true });
      fixture.db = null;
      await db.destroy();
    }
  }
}, 30_000);
