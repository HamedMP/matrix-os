import { once } from "node:events";
import { request, type Server } from "node:http";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { withMaxPayload } from "../../packages/gateway/src/websocket-payload.js";

// Fault detected: each upgrade that never becomes a socket stays in the adapter's memory for good.
let server: Server;
let waiters: Map<unknown, unknown>;
let admitted: PromiseWithResolvers<void>;
const onOpen = vi.fn();
beforeEach(async () => {
  onOpen.mockClear();
  admitted = Promise.withResolvers();
  const app = new Hono();
  const ws = createNodeWebSocket({ app });
  const limited = withMaxPayload(ws, 1_024);
  for (const [path, upgrade] of [["/limited", limited], ["/plain", ws.upgradeWebSocket]] as const) {
    app.get(path, async (c, next) => {
      if (c.req.query("slow")) await admitted.promise;
      return next();
    }, upgrade(() => ({ onOpen, onMessage: (event, socket) => { socket.send(event.data as string); } })));
  }
  // The adapter keeps this map to itself.
  const set = Map.prototype.set;
  vi.spyOn(Map.prototype, "set").mockImplementation(function (this: Map<unknown, unknown>, key, value) {
    if (typeof value === "object" && value !== null && "connectionSymbol" in value) waiters = this;
    return set.call(this, key, value);
  });
  server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }) as Server;
  ws.injectWebSocket(server);
  if (!server.listening) await once(server, "listening");
});
afterEach(async () => { vi.restoreAllMocks(); server.closeAllConnections(); await new Promise((resolve) => { server.close(resolve); }); });
const port = () => (server.address() as { port: number }).port;
const upgrade = (path: string, key: string) => request({ port: port(), host: "127.0.0.1", path, headers: {
  connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": key,
} }).on("error", () => { /* The server or this test ended it. */ });

it.each(["/limited", "/plain"])("forgets an upgrade of %s that fails, and one whose socket closed first", async (path) => {
  const refused = upgrade(path, "not a key");
  refused.end();
  expect((await once(refused, "response"))[0].statusCode).toBe(400);
  expect(waiters.size).toBe(0);

  const arrived = once(server, "upgrade");
  const left = upgrade(`${path}?slow=1`, "AAAAAAAAAAAAAAAAAAAAAA==");
  left.end();
  const [, socket] = await arrived;
  // The transport fails while the upgrade is still being decided.
  socket.destroy();
  waiters = null as never;
  admitted.resolve();
  await vi.waitFor(() => expect(waiters?.size).toBe(0));
  expect(onOpen).not.toHaveBeenCalled();

  const client = new WebSocket(`ws://127.0.0.1:${port()}${path}`);
  await once(client, "open");
  client.send("hello");
  expect(String((await once(client, "message"))[0])).toBe("hello");
  expect([waiters.size, onOpen.mock.calls.length]).toEqual([0, 1]);
  client.terminate();
});
