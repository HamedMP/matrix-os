import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { createConnection, createServer as createTcpServer, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { startPortForward, type PortForwardHandle, type PortForwardEventData } from "../../packages/sync-client/src/cli/port-forward.js";

import { createForwardTunnelHub } from "../../packages/gateway/src/forward-ws.js";
import { validateSyncJwt } from "../../packages/gateway/src/auth-jwt.js";
import { issueSyncJwt } from "../../packages/platform/src/sync-jwt.js";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { portCommand } from "../../packages/sync-client/src/cli/commands/port.js";
import { authFilePathForProfile, clearProfileAuth, saveAuth, saveProfileAuth } from "../../packages/sync-client/src/auth/token-store.js";
import { saveProfiles } from "../../packages/sync-client/src/lib/profiles.js";

const servers: Server[] = [];
const sockets: Socket[] = [];
const forwards: PortForwardHandle[] = [];

async function listen(server: Server): Promise<number> {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

async function forwardTo(port: number, onEvent?: (type: string, data: PortForwardEventData) => void, idleTimeoutMs = 30_000) {
  const forward = await startPortForward({
    gatewayUrl: `http://127.0.0.1:${port}`,
    token: "secret-bearer-token",
    localHost: "127.0.0.1",
    localPort: 0,
    remoteHost: "127.0.0.1",
    remotePort: 3000,
    idleTimeoutMs,
    onEvent,
  });
  forwards.push(forward);
  return forward;
}

async function connect(forward: PortForwardHandle): Promise<Socket> {
  const socket = createConnection(forward.localPort, "127.0.0.1");
  sockets.push(socket);
  await once(socket, "connect");
  return socket;
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(forwards.splice(0).map((forward) => forward.close()));
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe("port forward with real ws", () => {
  it.each(["local TCP close", "view disposal", "idle timeout"])(
    "handles a delayed WebSocket handshake after %s without an uncaught error",
    async (reason) => {
      const gateway = createServer();
      const upgraded = new Promise<Socket>((resolve) => {
        gateway.once("upgrade", (_request, socket) => {
          sockets.push(socket);
          resolve(socket);
          // Deliberately withhold the upgrade response: ws stays CONNECTING.
        });
      });
      const port = await listen(gateway);
      const events: Array<{ type: string; data: PortForwardEventData }> = [];
      const forward = await forwardTo(port, (type, data) => events.push({ type, data }), reason === "idle timeout" ? 250 : 30_000);
      const client = await connect(forward);
      await upgraded;

      if (reason === "local TCP close") client.destroy();
      if (reason === "view disposal") await forward.close();
      if (reason === "idle timeout") {
        await vi.waitFor(() => expect(events.some((event) => event.type === "connection_idle_timeout")).toBe(true));
      }

      await vi.waitFor(() => expect(events.filter((event) => event.type === "connection_close")).toHaveLength(1));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(events.filter((event) => event.type === "connection_error")).toEqual([]);
      expect(JSON.stringify(events)).not.toContain("secret-bearer-token");
    },
  );

  it("reports a failed WebSocket handshake once and closes the connection once", async () => {
    const gateway = createServer();
    gateway.on("upgrade", (_request, socket) => socket.destroy());
    const port = await listen(gateway);
    const events: Array<{ type: string; data: PortForwardEventData }> = [];
    const forward = await forwardTo(port, (type, data) => events.push({ type, data }));
    await connect(forward);

    await vi.waitFor(() => expect(events.filter((event) => event.type === "connection_close")).toHaveLength(1));
    expect(events.filter((event) => event.type === "connection_error").map((event) => event.data.code)).toEqual([
      "websocket_failed",
    ]);
    expect(JSON.stringify(events)).not.toContain("secret-bearer-token");
  });

  it("carries normal binary tunnel traffic through a real WebSocket", async () => {
    const gateway = createServer();
    const websocketServer = new WebSocketServer({ noServer: true });
    gateway.on("upgrade", (request, socket, head) => {
      websocketServer.handleUpgrade(request, socket, head, (ws) => {
        ws.on("message", (data, isBinary) => {
          if (!isBinary) {
            expect(JSON.parse(String(data))).toEqual({ type: "open", host: "127.0.0.1", port: 3000 });
            ws.send(JSON.stringify({ type: "ready" }));
          } else {
            ws.send(data, { binary: true });
          }
        });
      });
    });
    const port = await listen(gateway);
    const forward = await forwardTo(port);
    const client = await connect(forward);
    const received = new Promise<Buffer>((resolve) => client.once("data", (chunk) => resolve(Buffer.from(chunk))));
    client.write(Buffer.from("normal tunnel bytes"));
    await expect(received).resolves.toEqual(Buffer.from("normal tunnel bytes"));
    client.destroy();
    await forward.close();
    await new Promise<void>((resolve) => websocketServer.close(() => resolve()));
  });
});

it("bounds pending lookups and cancels a late result when the listener closes", async () => {
  const gateway = createServer();
  const upgrade = vi.fn((_request, socket) => socket.destroy());
  gateway.on("upgrade", upgrade);
  const port = await listen(gateway);
  const lookup = Promise.withResolvers<string>();
  const started = Promise.withResolvers<AbortSignal>();
  const forward = await startPortForward({
    gatewayUrl: `http://127.0.0.1:${port}`, token: "unused",
    localHost: "127.0.0.1", localPort: 0, remoteHost: "127.0.0.1", remotePort: 3000,
    maxConnections: 1,
    getToken: signal => { started.resolve(signal); return lookup.promise; },
  });
  forwards.push(forward);
  await connect(forward);
  const signal = await started.promise;
  const blocked = await connect(forward);
  await once(blocked, "close");
  await forward.close();
  await vi.waitFor(() => expect(signal.aborted).toBe(true));
  lookup.resolve("too late");
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(upgrade).not.toHaveBeenCalled();
});

it("keeps a local listener through a credential handoff and never dials on a failed lookup", async () => {
  const secret = randomBytes(32).toString("hex");
  let now = Math.floor(Date.now() / 1000);
  const issue = () => issueSyncJwt({
    secret, clerkUserId: "user_test", handle: "test-dev", runtimeSlot: "dev",
    gatewayUrl: "https://gateway.example", now, expiresInSec: 120,
  });
  // An independent issuer stands in for a second approved login. No renewal grant is simulated.
  const first = await issue();
  let current: string | null = first.token;
  const gateway = createServer();
  const echo = createTcpServer(socket => socket.pipe(socket));
  const hub = createForwardTunnelHub();
  const wss = new WebSocketServer({ noServer: true });
  const upgrades: boolean[] = [];
  gateway.on("upgrade", (request, socket, head) => {
    const bearer = request.headers.authorization?.replace(/^Bearer /, "") ?? "";
    void validateSyncJwt(bearer, { secret, expectedHandle: "test-dev", expectedRuntimeSlot: "dev", now })
      .then(() => {
        upgrades.push(true);
        wss.handleUpgrade(request, socket, head, ws => {
          const handler = hub.createHandler();
          ws.on("message", (data, binary) => handler.onMessage?.({ data: binary ? data : String(data) }, ws));
          ws.on("close", () => handler.onClose?.());
          ws.on("error", () => handler.onError?.());
          handler.onOpen?.({}, ws);
        });
      }, () => {
        upgrades.push(false);
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      });
  });
  gateway.listen(0, "127.0.0.1");
  echo.listen(0, "127.0.0.1");
  await Promise.all([once(gateway, "listening"), once(echo, "listening")]);
  const forward = await startPortForward({
    gatewayUrl: "http://127.0.0.1:" + (gateway.address() as AddressInfo).port,
    token: first.token,
    getToken: async () => {
      if (!current) throw new Error("No current credential");
      return current;
    },
    localHost: "127.0.0.1", localPort: 0, remoteHost: "127.0.0.1",
    remotePort: (echo.address() as AddressInfo).port,
  });
  function roundTrip() {
    return new Promise<string>(resolve => {
      const socket = createConnection(forward.localPort, "127.0.0.1");
      socket.setTimeout(3000, () => socket.destroy());
      socket.on("error", () => socket.destroy());
      socket.on("close", () => resolve("closed"));
      socket.once("data", chunk => { resolve(String(chunk)); socket.destroy(); });
      socket.write("alive");
    });
  }
  try {
    expect(await roundTrip()).toBe("alive");
    now += 90;
    current = (await issue()).token;
    now += 61;
    expect(await Promise.all([roundTrip(), roundTrip()])).toEqual(["alive", "alive"]);
    current = null;
    expect(await roundTrip()).toBe("closed");
    expect(upgrades).toEqual([true, true, true]);
    current = (await issue()).token;
    expect(await roundTrip()).toBe("alive");
  } finally {
    await forward.close();
    await hub.close();
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    gateway.close();
    echo.close();
  }
});

it("uses a fresh credential only for the original profile, account, runtime and gateway", async () => {
  const root = await mkdtemp(join(tmpdir(), "matrix-forward-profile-"));
  vi.stubEnv("HOME", root);
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    const platformUrl = "https://platform.example";
    const profiles = (gatewayUrl: string) => saveProfiles({ active: "cloud", profiles: { cloud: { platformUrl, gatewayUrl } } });
    await profiles("https://gateway.example");
    const original = {
      accessToken: "initial", expiresAt: Date.now() + 60_000,
      userId: "user_cloud", handle: "cloud", runtimeSlot: "primary",
    };
    await saveProfileAuth("cloud", original);
    const startForward = vi.fn(async (options: Parameters<typeof startPortForward>[0]) => ({
      ...options, ready: Promise.resolve(), closed: Promise.resolve(), close: async () => {},
    }));
    const run = async (args: Record<string, string> = {}) => {
      await portCommand.subCommands!.forward.run!({
        args: { spec: "3000", json: true, startForward, ...args },
      } as never);
      return startForward.mock.calls.at(-1)![0].getToken;
    };
    // A profile rotation must never disclose the new token to an override.
    expect(await run({ gateway: "https://elsewhere.example" })).toBeUndefined();
    expect(await run({ token: "explicit" })).toBeUndefined();
    const getToken = await run();
    expect(getToken).toBeTypeOf("function");
    const read = () => getToken!(new AbortController().signal);
    const replacement = { ...original, accessToken: "replacement" };
    await saveProfileAuth("cloud", replacement);
    expect(await read()).toBe("replacement");
    for (const change of [
      { userId: "another" }, { runtimeSlot: "dev" }, { handle: "elsewhere" }, { expiresAt: 0 },
    ]) {
      await saveProfileAuth("cloud", { ...replacement, ...change });
      await expect(read()).rejects.toThrow();
    }
    await saveProfileAuth("cloud", replacement);
    await clearProfileAuth("cloud");
    await expect(read()).rejects.toThrow();
    const device = { ...original, sessionId: randomUUID(), expiresAt: Date.now() + 3600_000 };
    const saveDevice = (id: string, accessToken: string) =>
      saveAuth({ ...device, sessionId: id, accessToken }, authFilePathForProfile("cloud"),
        { privateKey: "local-only", origin: "https://platform.example" });
    await saveDevice(device.sessionId, "first");
    const pinned = await run();
    await saveDevice(device.sessionId, "renewed");
    expect(await pinned!(new AbortController().signal)).toBe("renewed");
    await saveDevice(randomUUID(), "separately-approved");
    await expect(pinned!(new AbortController().signal)).rejects.toThrow("identity changed");
    await expect(read()).rejects.toThrow("identity changed");
    await saveProfileAuth("cloud", replacement);
    await profiles("https://new.example");
    await expect(read()).rejects.toThrow();
  } finally {
    stdout.mockRestore();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
