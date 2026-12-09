import { createHash, createHmac, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopPairingChallengeSchema, desktopPairingProofMessage } from "@matrix-os/contracts";
import { DesktopLinkChallengeFrameSchema, desktopLinkProofMessage } from "@matrix-os/contracts/desktop-link";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { readDesktopLinkConfig, registerDesktopLinkRoutes } from "../../packages/gateway/src/desktop-link/routes.js";
import type { DesktopPairingDatabase } from "../../packages/gateway/src/desktop-pairing/database.js";
import { createRuntimeDesktopPairingRoutes } from "../../packages/gateway/src/desktop-pairing/routes.js";
import { getUserMachine, insertUserMachine, type PlatformDB } from "../../packages/platform/src/db.js";
import { registerPlatformWebSocketUpgradeHandler } from "../../packages/platform/src/platform-websocket-upgrade.js";
import { buildOwnedMachineEnv } from "../../packages/platform/src/owned-machines/machine-routes.js";
import { createOwnedSubstrate } from "../../packages/platform/src/substrates/owned-substrate.js";
import { createSubstrateRegistry } from "../../packages/platform/src/substrates/registry.js";
import { issueSyncJwt } from "../../packages/platform/src/sync-jwt.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "./native-platform-db-test-helper.js";

const tls = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("node:tls", async (original) => ({ ...await original<typeof import("node:tls")>(), connect: tls.connect }));

const OWNER = "owner_mac";
const HANDLE = "owner-mac";
const MACHINE = "6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5b";
const MAIN = "6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5c";
const SLOT = "owned-0a1b2c3d";
const HOST = "0123456789abcdef.m.example.net";
const SECRET = "platform-secret-owned-desktop-link-test";
const JWT_SECRET = "jwt-secret-owned-desktop-link-test";
const SLOT_PATH = `/vm/${HANDLE}/~runtime/${SLOT}/ws/desktop-link`;

let db: PlatformDB;
let platform: Server;
let gateway: ReturnType<typeof serve>;
let drain: () => void;
let ownerHeaders: Record<string, string>;
const sockets: WebSocket[] = [];

function port(server: Pick<Server, "address">): number {
  return (server.address() as AddressInfo).port;
}

beforeEach(async () => {
  ({ db } = await createTestPlatformDb());
  await insertUserMachine(db, {
    machineId: MACHINE, clerkUserId: OWNER, handle: HANDLE, runtimeSlot: SLOT, provisioningClass: "owned",
    substrate: "owned", runtimeTokenEpoch: 3, status: "running", lastSeenAt: new Date().toISOString(),
    privateAddress: HOST, provisionedAt: new Date().toISOString(),
  });
  await insertUserMachine(db, {
    machineId: MAIN, clerkUserId: OWNER, handle: HANDLE, runtimeSlot: "primary",
    status: "running", publicIPv4: "203.0.113.41", provisionedAt: new Date().toISOString(),
  });
  const machine = await getUserMachine(db, MACHINE);
  if (!machine) throw new Error("Missing enrolled runtime");
  const owned = buildOwnedMachineEnv({
    cloudflare: { apiBase: "https://example.net", accountId: "test", zoneId: "test", apiToken: "test" },
    hostSuffix: "m.example.net", hostPrefix: "", ingressService: "http://127.0.0.1:8790",
    access: null, publicUrl: "https://app.matrix-os.com", platformInternalUrl: "https://api.matrix-os.com",
    platformSecret: SECRET, updateChannel: "stable", fundedAiEnabled: false, fundedAiRelayUrl: "",
    platformSpeechEnabled: false,
  }, machine);
  const env = { ...owned, MATRIX_DESKTOP_PAIRING_ENABLED: "1", MATRIX_DESKTOP_LINK_ENABLED: "1" };
  vi.stubEnv("MATRIX_USER_ID", OWNER);
  vi.stubEnv("PLATFORM_JWT_SECRET", "");
  vi.stubEnv("PLATFORM_JWT_PUBLIC_KEY", "");
  ownerHeaders = {
    authorization: `Bearer ${owned.MATRIX_AUTH_TOKEN}`,
    "x-platform-user-id": OWNER,
    "x-platform-verified": createHmac("sha256", owned.MATRIX_AUTH_TOKEN).update(OWNER).digest("hex"),
    "content-type": "application/json",
  };
  const app = new Hono();
  app.use("*", authMiddleware(owned.MATRIX_AUTH_TOKEN));
  const ws = createNodeWebSocket({ app });
  const ownerDatabase = db.executor.withTables<DesktopPairingDatabase>();
  app.route("/api/desktop-pairing", await createRuntimeDesktopPairingRoutes({ env, ownerDatabase }));
  const registry = registerDesktopLinkRoutes({
    app, upgradeWebSocket: ws.upgradeWebSocket, config: readDesktopLinkConfig(env),
    admissionKey: owned.MATRIX_AUTH_TOKEN, ownerDatabase,
  });
  gateway = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  ws.injectWebSocket(gateway);
  if (!gateway.listening) await once(gateway, "listening");

  // Substitute the external tunnel dial; relay the real upgrade into Gateway auth and pairing.
  tls.connect.mockImplementation((_options, connected) => connect(port(gateway), "127.0.0.1", connected));
  platform = createServer((_req, res) => { res.writeHead(404); res.end(); });
  const shutdown = registerPlatformWebSocketUpgradeHandler({
    server: platform, app: { capturePlatformEvent: vi.fn() }, db, env: {},
    platformSecret: SECRET, platformJwtSecret: JWT_SECRET, legacyContainerRoutingEnabled: false, codeServerPort: 8080,
    serverFlags: { configured: true, evaluate: async () => true, onFlagChange: () => () => {}, shutdown: async () => {} },
    getRuntimeEntitlementDecision: () => ({ runtimeProxyAllowed: true } as never),
    getRuntimeEntitlementDecisionForUser: async () => ({ runtimeProxyAllowed: true } as never),
    substrates: createSubstrateRegistry([createOwnedSubstrate({
      hostSuffix: "m.example.net", access: null, loadMachine: async () => undefined,
    })]),
  });
  drain = () => { shutdown(); void registry?.drain(); };
  await new Promise<void>((resolve) => platform.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  drain();
  await Promise.all([platform, gateway].map(server => new Promise<void>((resolve) => server.close(() => resolve()))));
  await destroyTestPlatformDb(db);
  tls.connect.mockReset();
  vi.unstubAllEnvs();
});

async function dial(path: string, runtimeSlot = SLOT, owner = OWNER, handle = HANDLE): Promise<WebSocket> {
  const { token } = await issueSyncJwt({
    secret: JWT_SECRET, clerkUserId: owner, handle, runtimeSlot, gatewayUrl: "https://app.matrix-os.com",
  });
  const ws = new WebSocket(`ws://127.0.0.1:${port(platform)}${path}`, {
    headers: { host: "app.matrix-os.com", authorization: `Bearer ${token}`, "x-matrix-desktop-link-admission": "caller-forged" },
    handshakeTimeout: 3_000,
  });
  // The refusal tests finish before an upgrade, when teardown itself can emit an error.
  ws.on("error", () => {});
  sockets.push(ws);
  return ws;
}

async function assertRefused(ws: WebSocket, status: number) {
  const [, response] = await once(ws, "unexpected-response", { signal: AbortSignal.timeout(3_000) });
  response.resume();
  expect(response.statusCode).toBe(status);
}

describe("Desktop Link admission for enrolled owned computers", () => {
  it("pairs and upgrades through Platform with the enrolled runtime's current key", async () => {
    const keys = generateKeyPairSync("ed25519");
    const spki = keys.publicKey.export({ format: "der", type: "spki" });
    const deviceId = createHash("sha256").update(spki).digest("hex");
    const proof = (message: string) => sign(null, Buffer.from(message), keys.privateKey).toString("base64url");
    const request = (route: string, body: object) => fetch(`http://127.0.0.1:${port(gateway)}/api/desktop-pairing/${route}`, {
      method: "POST", headers: ownerHeaders, body: JSON.stringify(body), signal: AbortSignal.timeout(3_000),
    });
    const challenge = await request("challenge", { deviceId, revision: 0 });
    expect(challenge.status).toBe(200);
    const { nonce } = DesktopPairingChallengeSchema.parse(await challenge.json());
    expect((await request("pair", {
      nonce, publicKey: spki.toString("base64url"),
      signature: proof(desktopPairingProofMessage({ ownerId: OWNER, machineId: MACHINE, deviceId, revision: 0, nonce })),
    })).status).toBe(200);

    const ws = await dial(SLOT_PATH);
    const [raw] = await once(ws, "message", { signal: AbortSignal.timeout(3_000) });
    const { nonce: linkNonce } = DesktopLinkChallengeFrameSchema.parse(JSON.parse(String(raw)));
    const ready = once(ws, "message", { signal: AbortSignal.timeout(3_000) });
    ws.send(JSON.stringify({
      t: "proof", name: "Paired laptop", deviceId, revision: 1, app: { version: "0.9.0", os: "macOS 26.1" },
      signature: proof(desktopLinkProofMessage({ ownerId: OWNER, machineId: MACHINE, deviceId, revision: 1, nonce: linkNonce })),
    }));
    expect(JSON.parse(String((await ready)[0]))).toEqual({ t: "ready" });
    expect(tls.connect).toHaveBeenCalledOnce();
    expect(tls.connect.mock.calls[0]?.[0]).toMatchObject({ host: HOST, servername: HOST, rejectUnauthorized: true });
  });

  it.each([
    ["a Primary session", "primary", OWNER, 403],
    ["a different account", SLOT, "another_owner", 401],
  ])("refuses %s before dialing the owned runtime", async (_label, slot, owner, status) => {
    await assertRefused(await dial(SLOT_PATH, slot, owner), status);
    expect(tls.connect).not.toHaveBeenCalled();
  });

  it("does not fall back to another machine after owned enrollment is revoked", async () => {
    await db.executor.updateTable("user_machines").set({ status: "deleted", deleted_at: new Date().toISOString() })
      .where("machine_id", "=", MACHINE).execute();
    await assertRefused(await dial(SLOT_PATH), 401);
    expect(tls.connect).not.toHaveBeenCalled();
  });

  it("does not admit an owner-authenticated private preview", async () => {
    const preview = "pv-495-01234567";
    await insertUserMachine(db, {
      machineId: "6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5d", clerkUserId: OWNER, handle: preview,
      runtimeSlot: preview, provisioningClass: "private-preview", sourcePr: 495,
      confirmedBundleVersion: "v2026.12.09-pr495-1-1-abcdef0", status: "running",
      publicIPv4: "203.0.113.42", provisionedAt: new Date().toISOString(),
    });
    await assertRefused(await dial(`/vm/${preview}/ws/desktop-link`, preview, OWNER, preview), 403);
    expect(tls.connect).not.toHaveBeenCalled();
  });
});
