import { createServer, IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { attachGatewayWebSockets } from "../../packages/gateway/src/server/websocket-upgrade.js";

async function pendingUpgrade() {
  const entered = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  const app = new Hono();
  const socket = new Socket();
  app.get("/health", (context) => context.text("ok"));
  app.get("/test", () => {
    entered.resolve();
    return response.promise;
  });
  const server = createServer();
  const adapter = createNodeWebSocket({ app });
  attachGatewayWebSockets(server, adapter.injectWebSocket);
  const request = new IncomingMessage(socket);
  request.url = "/test";
  server.emit("upgrade", request, socket, Buffer.alloc(0));
  await entered.promise;
  return {
    socket,
    checkHealth: () => app.request("/health"),
    close() {
      response.resolve(new Response(null, { status: 403 }));
      socket.destroy();
    },
  };
}

function readReset() {
  return Object.assign(new Error("synthetic socket reset"), { code: "ECONNRESET", syscall: "read" });
}

it("closes only the disconnected client when a read reset arrives during upgrade admission", async () => {
  const upgrade = await pendingUpgrade();
  try {
    expect(() => upgrade.socket.emit("error", readReset())).not.toThrow();
    expect(upgrade.socket.destroyed).toBe(true);
    expect((await upgrade.checkHealth()).status).toBe(200);
  } finally {
    upgrade.close();
  }
});

it("leaves socket errors with the transport once it has an error listener", async () => {
  const upgrade = await pendingUpgrade();
  const onError = vi.fn();
  upgrade.socket.on("error", onError);
  try {
    const reset = readReset();
    upgrade.socket.emit("error", reset);
    expect(onError).toHaveBeenCalledExactlyOnceWith(reset);
    expect(upgrade.socket.destroyed).toBe(false);
  } finally {
    upgrade.close();
  }
});

it("preserves unexpected errors at the upgrade boundary", async () => {
  const upgrade = await pendingUpgrade();
  try {
    const error = new Error("synthetic unexpected error");
    expect(() => upgrade.socket.emit("error", error)).toThrow(error);
  } finally {
    upgrade.close();
  }
});
