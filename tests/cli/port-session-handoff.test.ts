import { once } from "node:events";
import { createServer } from "node:http";
import { createConnection, createServer as createTcpServer, type AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { startPortForward } from "../../packages/sync-client/src/cli/port-forward.js";
import { createForwardTunnelHub } from "../../packages/gateway/src/forward-ws.js";
import { validateSyncJwt } from "../../packages/gateway/src/auth-jwt.js";
import { issueSyncJwt } from "../../packages/platform/src/sync-jwt.js";
import { randomBytes } from "node:crypto";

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
