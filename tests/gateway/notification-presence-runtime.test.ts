import { once } from "node:events";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Kysely } from "kysely";
import { afterEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { NotificationServerFrameSchema, type NotificationServerFrame } from "@matrix-os/contracts/notifications";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { createNotificationPresenceRuntime } from "../../packages/gateway/src/notifications/presence-runtime.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../packages/gateway/src/notifications/schema.js";
import { issueSyncJwt } from "../../packages/platform/src/sync-jwt.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

const OWNER = "user_notification_owner";
const STRANGER = "user_notification_stranger";
const HANDLE = "notification-test";
const TOKEN = "notification-owner-bearer";
const SECRET = "notification-presence-test-secret-over-32";
const DEVICE = "notification_device_1";
const hello = { type: "hello", surface: "electron", permission: "granted", appVersion: "1.2.3", deviceId: DEVICE };
const presence = { type: "presence", attended: true, idleMs: 200, visible: true, focused: true,
  viewingChatId: "chat_notification", runActiveInView: true };
const closeTasks: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const close of closeTasks.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
});

async function start() {
  vi.stubEnv("MATRIX_USER_ID", OWNER);
  vi.stubEnv("MATRIX_AUTH_TOKEN", TOKEN);
  vi.stubEnv("MATRIX_HANDLE", HANDLE);
  vi.stubEnv("PLATFORM_JWT_SECRET", SECRET);
  let now = Date.UTC(2026, 11, 1);
  const { dialect } = await createTestPGlite();
  const db = new Kysely<NotificationDatabase>({ dialect });
  closeTasks.push(() => db.destroy());
  await bootstrapNotificationDatabase(db);
  const app = new Hono();
  app.use("*", authMiddleware(TOKEN, {
    resolveMatrixMcpCapability: (token) => token === "test-delegated-capability" ? OWNER : null,
  }));
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });
  const sendTest = vi.fn(async (_deviceId: string) => ({ delivered: false, channel: null }) as const);
  const runtime = createNotificationPresenceRuntime({ db, env: process.env, now: () => now, sendTest });
  runtime.registerRoutes(app, upgradeWebSocket);
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  injectWebSocket(server);
  if (!server.listening) await once(server, "listening");
  closeTasks.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  closeTasks.push(() => runtime.close());
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test listener");

  function connect(auth: { queryToken: string } | { bearer: string } | null = { bearer: TOKEN }) {
    const target = new URL(`ws://127.0.0.1:${address.port}/ws/notifications`);
    if (auth && "queryToken" in auth) target.searchParams.set("token", auth.queryToken);
    const socket = new WebSocket(target, { headers: auth && "bearer" in auth ? { Authorization: `Bearer ${auth.bearer}` } : {} });
    let handshakeStatus: number | undefined;
    let closeCode: number | undefined;
    const frames: NotificationServerFrame[] = [];
    socket.on("unexpected-response", (_request, res) => {
      handshakeStatus = res.statusCode;
      res.resume();
      socket.terminate();
    });
    socket.on("error", () => { /* Observed through the upgrade status or close code. */ });
    socket.on("close", code => { closeCode = code; });
    socket.on("message", data => frames.push(NotificationServerFrameSchema.parse(JSON.parse(String(data)))));
    closeTasks.push(() => { if (socket.readyState !== WebSocket.CLOSED) socket.terminate(); });
    return { socket, frames, status: () => handshakeStatus, code: () => closeCode,
      async send(frame: unknown) {
        if (socket.readyState === WebSocket.CONNECTING) await once(socket, "open");
        socket.send(JSON.stringify(frame));
      } };
  }
  function devices(path = "", body?: unknown, bearer = TOKEN) {
    return app.request(`/api/notifications/devices${path}`, {
      method: body === undefined ? "GET" : "PATCH",
      headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  function testNotice(body: unknown, bearer = TOKEN) {
    return app.request("/api/notifications/test", { method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
      body: JSON.stringify(body) });
  }
  return { connect, devices, testNotice, sendTest, db, runtime, now: () => now, advance: (ms: number) => { now += ms; } };
}

async function tokenFor(userId: string): Promise<string> {
  const { token } = await issueSyncJwt({ secret: SECRET, clerkUserId: userId, handle: HANDLE,
    gatewayUrl: `https://${HANDLE}.matrix-os.com` });
  return token;
}

it("registers clients before ready and retains owner changes across a replacement connection", async () => {
  const { connect, devices, runtime, now, advance } = await start();
  const first = connect({ queryToken: await tokenFor(OWNER) });
  await first.send(hello);
  await vi.waitFor(() => expect(first.frames).toEqual([{ type: "ready" }]));
  const device = { deviceId: DEVICE, surface: "electron", permission: "granted", enabled: true,
    appVersion: "1.2.3", label: "Electron Desktop", lastSeenAt: new Date(now()).toISOString() };
  expect(await (await devices("?runtime=review")).json()).toEqual({ devices: [device] });
  expect((await devices("?runtime=review&runtime=primary")).status).toBe(400);
  await first.send(presence);
  await vi.waitFor(() => expect(runtime.registry?.list(OWNER)).toMatchObject([
    { deviceId: DEVICE, presence, enabled: true, receivedAt: now(), lastActiveAt: now() - 200 },
  ]));
  expect(runtime.registry?.list(STRANGER)).toEqual([]);
  const patch = await devices(`/${DEVICE}`, { enabled: false, label: "Office Mac" });
  expect(patch.status).toBe(200);
  expect(await patch.json()).toEqual({ device: { ...device, enabled: false, label: "Office Mac" } });
  expect(runtime.registry?.list(OWNER)[0]?.enabled).toBe(false);

  advance(500);
  const replacement = connect();
  await replacement.send({ ...hello, permission: "denied", appVersion: "1.2.4" });
  await vi.waitFor(() => {
    expect(replacement.frames).toEqual([{ type: "ready" }]);
    expect(first.frames.at(-1)).toEqual({ type: "closing" });
    expect(first.code()).toBe(4009);
  });
  const persisted = await (await devices()).json();
  expect(persisted.devices).toEqual([{ ...device, enabled: false, label: "Office Mac", permission: "denied",
    appVersion: "1.2.4", lastSeenAt: new Date(now()).toISOString() }]);
  await replacement.send(presence);
  await vi.waitFor(() => expect(runtime.registry?.list(OWNER)[0]?.enabled).toBe(false));
  advance(60_000);
  expect(runtime.registry?.list(OWNER)).toEqual([]);
  await runtime.close();
  await vi.waitFor(() => {
    expect(replacement.frames.at(-1)).toEqual({ type: "closing" });
    expect(replacement.code()).toBe(1001);
  });
});

it("refuses other owners and run-scoped capabilities before upgrade and preserves foreign device rows", async () => {
  const { connect, devices, db } = await start();
  const strangerToken = await tokenFor(STRANGER);
  const missing = connect(null);
  const stranger = connect({ bearer: strangerToken });
  const delegated = connect({ bearer: "test-delegated-capability" });
  await vi.waitFor(() => {
    expect(missing.status()).toBe(401);
    expect(stranger.status()).toBe(403);
    expect(delegated.status()).toBe(401);
  });
  await db.insertInto("notification_devices").values({ owner_id: STRANGER, device_id: DEVICE, surface: "electron",
    enabled: false, label: "Foreign device", permission: "denied", app_version: null, last_seen_at: new Date() }).execute();
  expect((await devices("", undefined, strangerToken)).status).toBe(403);
  expect(await (await devices()).json()).toEqual({ devices: [] });
  expect((await devices(`/${DEVICE}`, { enabled: true })).status).toBe(404);
  expect((await devices(`/${DEVICE}`, { userId: OWNER })).status).toBe(400);
  expect((await devices(`/${DEVICE}`, { label: "x".repeat(1024) })).status).toBe(413);
  const collision = connect();
  await collision.send(hello);
  await vi.waitFor(() => expect(collision.code()).toBe(1008));
  expect(collision.frames).toEqual([]);
  expect(await db.selectFrom("notification_devices").select(["owner_id", "label", "enabled", "permission"]).execute())
    .toEqual([{ owner_id: STRANGER, label: "Foreign device", enabled: false, permission: "denied" }]);
});

it("caps frame bytes and arrival rate, requires hello first, and responds to valid pings", async () => {
  const { connect } = await start();
  const noHello = connect();
  const oversize = connect();
  const duplicateField = connect();
  const client = connect();
  await noHello.send(presence);
  await oversize.send({ ...hello, appVersion: "x".repeat(4096) });
  await duplicateField.send({ ...hello, ownerId: OWNER });
  await client.send(hello);
  await vi.waitFor(() => expect(client.frames).toEqual([{ type: "ready" }]));
  await client.send({ type: "ping" });
  await vi.waitFor(() => expect(client.frames.at(-1)).toEqual({ type: "pong" }));
  for (let index = 0; index < 10; index++) await client.send({ type: "ping" });
  await vi.waitFor(() => {
    for (const socket of [noHello, oversize, duplicateField, client]) expect(socket.code()).toBe(1008);
  });
});

it("restricts test requests to the owner, a device ID and three sends per minute", async () => {
  const { testNotice, sendTest, advance } = await start();
  expect((await testNotice({ deviceId: DEVICE }, await tokenFor(STRANGER))).status).toBe(403);
  expect((await testNotice({ deviceId: DEVICE, title: "user-controlled" })).status).toBe(400);
  expect((await testNotice({ deviceId: "x".repeat(1024) })).status).toBe(413);
  for (let index = 0; index < 3; index++) {
    const result = await testNotice({ deviceId: DEVICE });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ delivered: false, channel: null });
  }
  expect((await testNotice({ deviceId: DEVICE })).status).toBe(429);
  expect(sendTest).toHaveBeenCalledTimes(3);
  expect(sendTest).toHaveBeenCalledWith(DEVICE);
  advance(60_000);
  expect((await testNotice({ deviceId: DEVICE })).status).toBe(200);
});
