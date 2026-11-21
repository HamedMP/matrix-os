import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { Hono, type Context } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { WebSocket } from "ws";
import { HERDR_TERMINAL_WORKSPACE_ID } from "@matrix-os/contracts/herdr-terminals";
import { createTerminalEventHub } from "../../packages/gateway/src/terminal-agent/events.js";
import { registerTerminalEventWebSocket } from "../../packages/gateway/src/terminal-agent/events-ws.js";

const OWNER = "user_owner";
const matrixWorkspace = "tws_0123456789abcdef0123456789abcdef";
const matrixTab = "tt_0123456789abcdef0123456789abcdef";
const herdrTab = "tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function workspace(id: string, tabId: string) {
  return {
    id, scope: "main", canonicalSize: { cols: 80, rows: 24 }, status: "running", revision: 0,
    createdAt: "2026-11-11T10:00:00.000Z", updatedAt: "2026-11-11T10:00:00.000Z",
    tabs: [{
      id: tabId, workspaceId: id, name: "shell", cwd: "", status: "running", revision: 0, order: 0, accessScope: "owner",
      createdAt: "2026-11-11T10:00:00.000Z", updatedAt: "2026-11-11T10:00:00.000Z",
    }],
  };
}

async function gateway() {
  const hub = createTerminalEventHub({
    runtime: { listWorkspaces: async () => [workspace(matrixWorkspace, matrixTab), workspace(HERDR_TERMINAL_WORKSPACE_ID, herdrTab)] as never },
    status: { get: async () => undefined, list: async () => new Map() },
    autoStart: false,
  });
  cleanup.push(() => hub.shutdown());
  const app = new Hono();
  const ws = createNodeWebSocket({ app });
  const query = (c: Context, name: string) => new URL(c.req.url).searchParams.get(name) ?? undefined;
  registerTerminalEventWebSocket({
    app, upgradeWebSocket: ws.upgradeWebSocket, hub,
    getPrincipal: (c) => ({ userId: query(c, "user") ?? "", source: "test" as never }),
    getPreviewTerminalOwner: (c) => query(c, "previewOwner"),
    terminalOwnerIds: [OWNER],
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  ws.injectWebSocket(server);
  if (!server.listening) await once(server, "listening");
  cleanup.push(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listener");
  return {
    async snapshot(search: string) {
      const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws/terminal/events?${search}`);
      cleanup.push(() => socket.terminate());
      const frames: Array<Record<string, unknown>> = [];
      socket.on("message", (data) => { frames.push(JSON.parse(String(data))); });
      const start = Date.now();
      while (!frames.some((frame) => frame.type === "snapshot")) {
        if (Date.now() - start > 2_000) throw new Error(`timed out; frames: ${JSON.stringify(frames)}`);
        await hub.tick();
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return frames.find((frame) => frame.type === "snapshot") as { tabs: Array<{ ref: { workspaceId: string } }> };
    },
  };
}

// Fault detected: a delegated preview collaborator discovers the owner's personal Herdr shells.
describe("WS /ws/terminal/events", () => {
  it("streams Herdr terminals to the owner but not to a delegated preview collaborator", async () => {
    const { snapshot } = await gateway();
    const owner = await snapshot(`user=${OWNER}`);
    expect(owner.tabs.map((tab) => tab.ref.workspaceId)).toEqual([matrixWorkspace, HERDR_TERMINAL_WORKSPACE_ID]);
    const collaborator = await snapshot(`user=user_collaborator&previewOwner=${OWNER}`);
    expect(collaborator.tabs.map((tab) => tab.ref.workspaceId)).toEqual([matrixWorkspace]);
  });
});
