/**
 * Cloud Run treats an upgrade whose connection closes without any HTTP response as an instance
 * failure ("the HTTP response was malformed or connection to the instance had an error") and
 * stops routing new requests to that instance. One client retrying an unauthenticated `/ws`
 * every 30s took a platform instance out of service every 30s. Every refusal the upgrade
 * listener makes before the upstream answers must therefore send a real HTTP status first;
 * only a relay that has already passed upstream bytes to the client may be closed bare.
 */
import { EventEmitter } from "node:events";
import { createHash, generateKeyPairSync } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { insertUserMachine } from "../../packages/platform/src/db.js";
import { registerPlatformWebSocketUpgradeHandler } from "../../packages/platform/src/platform-websocket-upgrade.js";
import type { CustomerVpsTlsPolicy } from "../../packages/platform/src/customer-vps-tls.js";
import { rejectWebSocketUpgrade } from "../../packages/platform/src/websocket-upgrade-rejection.js";
import { createCollaborationControlUpgradeHandler } from "../../packages/platform/src/collaboration/control-upgrade.js";
import { handleInternalGeminiLiveProxyUpgrade } from "../../packages/platform/src/gemini-live-proxy.js";
import { issueSyncJwt } from "../../packages/platform/src/sync-jwt.js";
import { JWT_SECRET, setupProxyRoutingTest, cleanupProxyRoutingTest } from "./proxy-routing-test-utils.js";

const tls = vi.hoisted(() => ({ upstreams: [] as Array<EventEmitter & { writes: string[]; destroyed: boolean; noDelay: boolean[] }>, peerKey: undefined as unknown }));
vi.mock("node:tls", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  class Upstream extends Emitter {
    writes: string[] = [];
    destroyed = false;
    noDelay: boolean[] = [];
    write(value: string) { this.writes.push(value); return true; }
    setNoDelay(value = true) { this.noDelay.push(value); return this; }
    pipe() { return this; }
    getPeerX509Certificate() { return { publicKey: tls.peerKey }; }
    destroy(error?: Error) {
      if (!this.destroyed) { this.destroyed = true; if (error) this.emit("error", error); this.emit("close"); }
      return this;
    }
  }
  return {
    connect: (_options: unknown, onConnect: () => void) => {
      const upstream = new Upstream();
      tls.upstreams.push(upstream as unknown as EventEmitter & { writes: string[]; destroyed: boolean; noDelay: boolean[] });
      queueMicrotask(onConnect);
      return upstream;
    },
  };
});

/** A writable client socket that records what was written or ended on it. */
class ClientSocket extends EventEmitter {
  writes: string[] = [];
  ended: string[] = [];
  destroyed = false;
  writable = true;
  noDelay: boolean[] = [];
  write(value: string) { this.writes.push(value); return true; }
  setNoDelay(value = true) { this.noDelay.push(value); return this; }
  end(value?: string, callback?: () => void) {
    if (value !== undefined) this.ended.push(value);
    this.writable = false;
    // A real socket reports the flush on a later turn, after the refusing code has returned.
    setImmediate(() => callback?.());
    return this;
  }
  pipe() { return this; }
  destroy() { if (!this.destroyed) { this.destroyed = true; this.writable = false; this.emit("close"); } return this; }
}

const machineId = "22222222-2222-4222-8222-222222222222";
let db: PlatformDB;
beforeEach(async () => { db = await setupProxyRoutingTest(); tls.upstreams.length = 0; });
afterEach(async () => { await cleanupProxyRoutingTest(db); });

function listen(overrides: { runtimeProxyAllowed?: boolean; env?: Record<string, string>; customerVpsTls?: CustomerVpsTlsPolicy } = {}) {
  const server = new EventEmitter();
  const decision = { runtimeProxyAllowed: overrides.runtimeProxyAllowed ?? true } as never;
  registerPlatformWebSocketUpgradeHandler({
    customerVpsTls: overrides.customerVpsTls,
    server: server as Server, app: { capturePlatformEvent: vi.fn() }, db,
    env: overrides.env ?? {}, platformSecret: "platform-secret-upgrade-rejection", platformJwtSecret: JWT_SECRET, legacyContainerRoutingEnabled: false,
    codeServerPort: 8080, getRuntimeEntitlementDecision: () => decision, getRuntimeEntitlementDecisionForUser: async () => decision,
  });
  return server.listeners("upgrade")[0] as (req: IncomingMessage, socket: ClientSocket, head: Buffer) => Promise<void>;
}

async function upgrade(listener: ReturnType<typeof listen>, req: { url: string; headers: Record<string, string> }): Promise<ClientSocket> {
  const socket = new ClientSocket();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await listener({ method: "GET", ...req } as unknown as IncomingMessage, socket, Buffer.alloc(0));
  } finally {
    warn.mockRestore();
  }
  return socket;
}

async function ownerToken(): Promise<string> {
  const { token } = await issueSyncJwt({ secret: JWT_SECRET, clerkUserId: "user_owner", handle: "owner-handle", gatewayUrl: "https://app.matrix-os.com" });
  return token;
}

async function seedRunningMachine(): Promise<void> {
  await insertUserMachine(db, {
    machineId, clerkUserId: "user_owner", handle: "owner-handle", runtimeSlot: "primary", status: "running",
    hetznerServerId: 200, publicIPv4: "203.0.113.20", imageVersion: "dev", serverType: "cpx22",
    provisionedAt: "2026-07-16T00:00:00.000Z",
  });
}

function statusLine(socket: ClientSocket): string | undefined {
  return [...socket.writes, ...socket.ended].join("").split("\r\n")[0];
}

describe("platform WebSocket upgrade refusals", () => {
  it('refuses valid signed noncohort bearer, cookie and query JWTs before opening an upstream', async () => {
    await seedRunningMachine();
    const token = await ownerToken();
    const listener = listen({ env: { MATRIX_PILOT_ACCESS_ENABLED: 'true', MATRIX_PILOT_ALLOWED_CLERK_IDS: 'user_pilotA' } });
    for (const request of [
      { url: '/ws', headers: { host: 'app.matrix-os.com', authorization: `Bearer ${token}` } },
      { url: '/ws', headers: { host: 'app.matrix-os.com', cookie: `matrix_app_session=${token}` } },
      { url: `/vm/owner-handle/ws?token=${token}`, headers: { host: 'app.matrix-os.com' } },
      { url: `/ws?token=${token}`, headers: { host: 'code.matrix-os.com' } },
    ]) {
      const socket = await upgrade(listener, request);
      expect(statusLine(socket)).toBe('HTTP/1.1 403 Forbidden');
      expect([...socket.writes, ...socket.ended].join('')).toContain('Cache-Control: no-store');
    }
    expect(tls.upstreams).toHaveLength(0);
  });

  it('keeps admitted native query-token forwarding bound to the signed cohort actor', async () => {
    await seedRunningMachine();
    const socket = await upgrade(listen({ env: { MATRIX_PILOT_ACCESS_ENABLED: 'true', MATRIX_PILOT_ALLOWED_CLERK_IDS: 'user_owner' } }), {
      url: `/vm/owner-handle/ws?token=${await ownerToken()}`, headers: { host: 'app.matrix-os.com', 'x-platform-user-id': 'user_forged', 'x-platform-verified': 'forged' },
    });
    await vi.waitFor(() => expect(tls.upstreams.at(-1)?.writes.length).toBeGreaterThan(0));
    expect(tls.upstreams[0].writes[0]).toContain('x-platform-user-id: user_owner');
    expect(tls.upstreams[0].writes[0]).not.toContain('forged');
    socket.destroy(); tls.upstreams[0].destroy();
  });

  it("answers an unauthenticated upgrade with 401 before closing", async () => {
    const socket = await upgrade(listen(), { url: "/ws", headers: { host: "app.matrix-os.com", upgrade: "websocket" } });
    expect(statusLine(socket)).toBe("HTTP/1.1 401 Unauthorized");
    await vi.waitFor(() => expect(socket.destroyed).toBe(true));
  });

  it("answers an upgrade for a host it does not route with 404 before closing", async () => {
    const socket = await upgrade(listen(), { url: "/ws", headers: { host: "unrouted.example.com", upgrade: "websocket" } });
    expect(statusLine(socket)).toBe("HTTP/1.1 404 Not Found");
    await vi.waitFor(() => expect(socket.destroyed).toBe(true));
  });

  it("answers an entitlement-denied upgrade with 403 before closing", async () => {
    await seedRunningMachine();
    const socket = await upgrade(listen({ runtimeProxyAllowed: false }), {
      url: "/ws", headers: { host: "app.matrix-os.com", upgrade: "websocket", authorization: `Bearer ${await ownerToken()}` },
    });
    expect(statusLine(socket)).toBe("HTTP/1.1 403 Forbidden");
  });

  it("answers 502 when the home connection fails before the home has answered", async () => {
    await seedRunningMachine();
    const socket = await upgrade(listen(), {
      url: "/ws", headers: { host: "app.matrix-os.com", upgrade: "websocket", authorization: `Bearer ${await ownerToken()}` },
    });
    await vi.waitFor(() => expect(tls.upstreams.at(-1)?.writes.length).toBeGreaterThan(0));
    tls.upstreams.at(-1)!.emit("error", new Error("ECONNRESET"));
    expect(statusLine(socket)).toBe("HTTP/1.1 502 Bad Gateway");
    await vi.waitFor(() => expect(socket.destroyed).toBe(true));
  });

  // An upstream that fails before answering emits `error` and then `close`; both refuse. The second
  // refusal must not destroy the client socket before the first response has been flushed.
  it("flushes one 502 when the home connection errors and then closes before answering", async () => {
    await seedRunningMachine();
    const socket = await upgrade(listen(), {
      url: "/ws", headers: { host: "app.matrix-os.com", upgrade: "websocket", authorization: `Bearer ${await ownerToken()}` },
    });
    await vi.waitFor(() => expect(tls.upstreams.at(-1)?.writes.length).toBeGreaterThan(0));
    const upstream = tls.upstreams.at(-1)!;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      upstream.emit("error", new Error("ECONNRESET"));
      upstream.destroy();
    } finally {
      warn.mockRestore();
    }
    expect(socket.ended).toEqual(["HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n"]);
    expect(socket.destroyed).toBe(false);
    await vi.waitFor(() => expect(socket.destroyed).toBe(true));
  });

  it("disables Nagle on both relay halves so each keystroke frame is sent immediately", async () => {
    await seedRunningMachine();
    const socket = await upgrade(listen(), {
      url: "/ws/terminal/tab", headers: { host: "app.matrix-os.com", upgrade: "websocket", authorization: `Bearer ${await ownerToken()}` },
    });
    await vi.waitFor(() => expect(tls.upstreams.at(-1)?.writes.length).toBeGreaterThan(0));
    expect(tls.upstreams.at(-1)!.noDelay).toEqual([true]);
    expect(socket.noDelay).toEqual([true]);
    socket.destroy();
  });

  it("closes an established relay without writing an HTTP response", async () => {
    await seedRunningMachine();
    const socket = await upgrade(listen(), {
      url: "/ws", headers: { host: "app.matrix-os.com", upgrade: "websocket", authorization: `Bearer ${await ownerToken()}` },
    });
    await vi.waitFor(() => expect(tls.upstreams.at(-1)?.writes.length).toBeGreaterThan(0));
    const upstream = tls.upstreams.at(-1)!;
    // The home answered (101 and frames flow through the pipe); a later failure must not inject HTTP text.
    upstream.emit("data", Buffer.from("HTTP/1.1 101 Switching Protocols\r\n\r\n"));
    upstream.emit("error", new Error("ECONNRESET"));
    expect(socket.writes).toEqual([]);
    expect(socket.ended).toEqual([]);
    expect(socket.destroyed).toBe(true);
  });
});

describe("enforced VPS key check on upgrades", () => {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pin = createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex");
  const open = async (resolvePins: CustomerVpsTlsPolicy["resolvePins"]) => {
    tls.peerKey = publicKey;
    await seedRunningMachine();
    return upgrade(listen({ customerVpsTls: { mode: "enforce", resolvePins } }), {
      url: "/ws", headers: { host: "app.matrix-os.com", upgrade: "websocket", authorization: `Bearer ${await ownerToken()}` },
    });
  };

  it("forwards the session only after the enrolled key is confirmed", async () => {
    let confirm!: (pins: string[]) => void;
    const socket = await open(() => new Promise((resolve) => { confirm = resolve; }));
    await vi.waitFor(() => expect(confirm).toBeTypeOf("function"));
    expect(tls.upstreams[0]!.writes).toEqual([]);
    confirm([pin]);
    await vi.waitFor(() => expect(tls.upstreams[0]!.writes.length).toBeGreaterThan(0));
    socket.destroy();
  });

  it("writes nothing to an unknown key and answers the client with 502", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const socket = await open(async () => ["a".repeat(64)]);
    await vi.waitFor(() => expect(statusLine(socket)).toBe("HTTP/1.1 502 Bad Gateway"));
    expect(tls.upstreams[0]!.writes).toEqual([]);
    expect(tls.upstreams[0]!.destroyed).toBe(true);
    vi.restoreAllMocks();
  });

  it("answers 502 when the home closes while its key is being checked", async () => {
    let confirm!: (pins: string[]) => void;
    const socket = await open(() => new Promise((resolve) => { confirm = resolve; }));
    await vi.waitFor(() => expect(confirm).toBeTypeOf("function"));
    (tls.upstreams[0] as unknown as { destroy(): void }).destroy();
    confirm([pin]);
    await vi.waitFor(() => expect(statusLine(socket)).toBe("HTTP/1.1 502 Bad Gateway"));
    expect(tls.upstreams[0]!.writes).toEqual([]);
  });

  it("answers 502 when the home closes and its key check then fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let fail!: (error: Error) => void;
    const socket = await open(() => new Promise((_resolve, reject) => { fail = reject; }));
    await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
    (tls.upstreams[0] as unknown as { destroy(): void }).destroy();
    fail(new Error("database unavailable"));
    await vi.waitFor(() => expect(statusLine(socket)).toBe("HTTP/1.1 502 Bad Gateway"));
    expect(tls.upstreams[0]!.writes).toEqual([]);
    vi.restoreAllMocks();
  });
});

describe("rejectWebSocketUpgrade", () => {
  it("only destroys a socket that can no longer be written", () => {
    const socket = new ClientSocket();
    socket.writable = false;
    rejectWebSocketUpgrade(socket as never, 401);
    expect(socket.ended).toEqual([]);
    expect(socket.destroyed).toBe(true);
  });

  it("writes a bodyless status response with Connection: close", () => {
    const socket = new ClientSocket();
    rejectWebSocketUpgrade(socket as never, 503);
    expect(socket.ended).toEqual(["HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n"]);
  });
});

describe("rejectWebSocketUpgrade idempotence", () => {
  it("ignores a second refusal while the first response is flushing", async () => {
    const socket = new ClientSocket();
    rejectWebSocketUpgrade(socket as never, 401);
    rejectWebSocketUpgrade(socket as never, 503);
    expect(socket.ended).toHaveLength(1);
    expect(socket.destroyed).toBe(false);
    await vi.waitFor(() => expect(socket.destroyed).toBe(true));
  });
});

describe("other upgrade refusals flush their status before closing", () => {
  it("answers a control upgrade without runtime credentials with 401 and waits for the flush", async () => {
    const handler = createCollaborationControlUpgradeHandler({ stream: {} as never, authenticateRuntime: async () => null });
    const socket = new ClientSocket();
    try {
      await expect(handler.handleUpgrade(
        { url: "/internal/collaboration/control?ticket=abc", headers: {} } as unknown as IncomingMessage,
        socket as never,
        Buffer.alloc(0),
      )).resolves.toBe(true);
    } finally {
      handler.close();
    }
    expect(statusLine(socket)).toBe("HTTP/1.1 401 Unauthorized");
    expect(socket.destroyed).toBe(false);
    await vi.waitFor(() => expect(socket.destroyed).toBe(true));
  });

  it("answers an internal Gemini Live upgrade without a configured key with 503 and waits for the flush", async () => {
    const socket = new ClientSocket();
    await expect(handleInternalGeminiLiveProxyUpgrade({
      req: { url: "/internal/containers/alice/gemini-live", headers: {} } as unknown as IncomingMessage,
      socket: socket as never, head: Buffer.alloc(0), db, platformSecret: "secret", geminiApiKey: "",
    })).resolves.toBe(true);
    expect(statusLine(socket)).toBe("HTTP/1.1 503 Service Unavailable");
    expect(socket.destroyed).toBe(false);
    await vi.waitFor(() => expect(socket.destroyed).toBe(true));
  });
});
