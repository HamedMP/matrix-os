import { once } from "node:events";
import type { Duplex } from "node:stream";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import type { TerminalRef } from "@matrix-os/contracts";
import headless from "@xterm/headless";
import { Hono } from "hono";
import { ShellSocket } from "../../../desktop/src/renderer/src/lib/shell-socket.js";
import { registerTerminalWebSocketRoutes } from "../../../packages/gateway/src/server/terminal-ws-routes.js";
import { createSessionRuntimeBridge } from "../../../packages/gateway/src/session-runtime-bridge.js";
import { createTerminalWorkspaceProjectAdmission } from "../../../packages/gateway/src/shell/workspace-routes.js";
import { createTerminalLiveOwnership } from "../../../packages/gateway/src/terminal-live-ownership.js";
import type { TerminalRuntime } from "../../../packages/terminal-runtime/src/runtime.js";
import { TerminalRuntimeSocketClient } from "../../../packages/terminal-runtime/src/socket-client.js";
import { TerminalRuntimeSocketServer } from "../../../packages/terminal-runtime/src/socket-server.js";

/** Mount the desktop socket once and inspect the xterm buffer it paints across engine changes. */
export async function connectCutoverRenderer(homePath: string, runtime: TerminalRuntime, ref: TerminalRef) {
  const socketPath = join(homePath, "runtime.sock");
  const unix = new TerminalRuntimeSocketServer({ socketPath, runtime });
  await unix.start();
  const client = new TerminalRuntimeSocketClient({ socketPath });
  const app = new Hono();
  const ws = createNodeWebSocket({ app });
  const ownership = createTerminalLiveOwnership();
  const bridge = createSessionRuntimeBridge();
  registerTerminalWebSocketRoutes({
    app, homePath, upgradeWebSocket: ws.upgradeWebSocket, terminalWorkspaceRuntime: client,
    terminalLiveOwnership: ownership, workspaceSessionRuntimeBridge: bridge, chatRepository: null,
    terminalWorkspaceProjectAdmission: createTerminalWorkspaceProjectAdmission({ runtime: client }),
    terminalRuntimeOwnerIds: ["fixture"], getPrincipal: () => ({ userId: "fixture", source: "jwt" }),
    captureTerminalEvent() {}, logBestEffortFailure: console.warn,
    logUnexpectedJsonParseFailure: console.warn, logUnexpectedWsSendFailure: console.warn,
  });
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  const upgrades = new Set<Duplex>();
  server.on("upgrade", (_request, connection) => {
    if (upgrades.size >= 8) { connection.destroy(); return; }
    upgrades.add(connection);
    connection.once("close", () => upgrades.delete(connection));
  });
  ws.injectWebSocket(server);
  if (!server.listening) await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test gateway TCP port");
  const terminal = new headless.Terminal({ cols: 120, rows: 36, allowProposedApi: true });
  let attachments = 0;
  const socket = new ShellSocket({
    baseUrl: `http://127.0.0.1:${address.port}`, runtimeSlot: "primary", sessionName: `${ref.workspaceId}:${ref.tabId}`,
    events: {
      onState(state) { if (state === "attached") attachments++; },
      onOutput(data, _sequence, written) { terminal.write(data, written); },
      onRepaint() { terminal.reset(); }, onGap() {}, onExit() {},
    },
  });
  socket.connect();
  return {
    get attachments() { return attachments; },
    sendInput(data: string) { socket.sendInput(data); },
    screen() {
      const buffer = terminal.buffer.active;
      return Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true)).join("\n");
    },
    async close() {
      socket.dispose();
      for (const connection of upgrades) connection.destroy();
      await new Promise<void>((done) => server.close(() => done()));
      await unix.close();
      ownership.close();
      bridge.close();
      terminal.dispose();
    },
  };
}
