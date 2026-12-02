// The real gateway sockets, terminal runtime, Unix socket and Zellij. Run it as
// packages/terminal-runtime/native-scroll/README.md describes for its own test:
//   MATRIX_TEST_ZELLIJ_BIN=/absolute/path/to/zellij-0.44.3 TMPDIR=/tmp pnpm exec vitest run \
//     --config vitest.integration.config.ts tests/gateway/app-os/terminal-attach.integration.ts
// It fails, and never skips, when that binary is missing.
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { AppOsServerFrameSchema, appOsFailure, createAppOsChunkAssembler, type AppOsServerFrame } from "@matrix-os/contracts/app-os";
import { registerAppOsSocket } from "../../../packages/gateway/src/app-os/socket.js";
import { registerTerminalWebSocketRoutes } from "../../../packages/gateway/src/server/terminal-ws-routes.js";
import { createTerminalEventHub } from "../../../packages/gateway/src/terminal-agent/events.js";
import { createTerminalLiveOwnership } from "../../../packages/gateway/src/terminal-live-ownership.js";
import { TerminalRuntime } from "../../../packages/terminal-runtime/src/runtime.js";
import { createTerminalRuntimeEnvironment } from "../../../packages/terminal-runtime/src/runtime-environment.js";
import { TerminalRuntimeSocketClient } from "../../../packages/terminal-runtime/src/socket-client.js";
import { TerminalRuntimeSocketServer } from "../../../packages/terminal-runtime/src/socket-server.js";
import { TerminalWorkspaceStore } from "../../../packages/terminal-runtime/src/workspace-store.js";
import { ZellijCliRuntimeAdapter } from "../../../packages/terminal-runtime/src/zellij-adapter.js";
import { initializeMatrixZellijConfig } from "../../../packages/terminal-runtime/src/zellij-bootstrap.js";

const OWNER = "user_owner";
const cleanup: Array<() => Promise<unknown> | unknown> = [];
let binaryPath = "";

beforeEach(async () => {
  binaryPath = process.env.MATRIX_TEST_ZELLIJ_BIN ?? "";
  if (!binaryPath) throw new Error("MATRIX_TEST_ZELLIJ_BIN must name the Zellij 0.44.3 binary");
  const { stdout } = await promisify(execFile)(binaryPath, ["--version"], { timeout: 5_000 });
  expect(stdout.trim()).toBe("zellij 0.44.3");
});
afterEach(async () => {
  const failures: unknown[] = [];
  for (const close of cleanup.splice(0).reverse()) {
    try { await close(); } catch (error: unknown) { failures.push(error); }
  }
  if (failures.length > 0) throw new AggregateError(failures, "Cleanup failed");
});

async function startGateway() {
  const homePath = await mkdtemp(join(tmpdir(), "aos-"));
  cleanup.push(() => rm(homePath, { recursive: true, force: true }));
  await initializeMatrixZellijConfig(homePath);
  const env = createTerminalRuntimeEnvironment({ homePath, uid: process.getuid?.() ?? 0, runtimeDir: homePath });
  const runtime = new TerminalRuntime({
    store: new TerminalWorkspaceStore({ homePath }),
    zellij: new ZellijCliRuntimeAdapter({ homePath, binaryPath, env }),
  });
  cleanup.push(() => runtime.shutdown());
  const socketPath = join(homePath, "runtime.sock");
  const runtimeServer = new TerminalRuntimeSocketServer({ socketPath, runtime });
  await runtimeServer.start();
  cleanup.push(() => runtimeServer.close());
  const workspace = await runtime.ensureWorkspace();
  const tab = await runtime.createTab(workspace.id, { name: "app", cwd: "", command: ["sh"] });
  cleanup.push(() => runtime.deleteWorkspace(workspace.id, { confirmTerminate: true }));

  const client = new TerminalRuntimeSocketClient({ socketPath });
  const ownership = createTerminalLiveOwnership();
  cleanup.push(() => ownership.close());
  const events = createTerminalEventHub({ runtime: client, status: { list: async () => new Map() } as never });
  cleanup.push(() => events.shutdown());
  const listeners = new Set<(identity: string) => void>();
  const authorize = vi.fn(async (app: string) => ({ ok: true as const, app: { identity: app }, scope: "terminal.control" as const }));
  const sessionDeps = {
    homePath, terminalWorkspaceRuntime: client, terminalLiveOwnership: ownership,
    workspaceSessionRuntimeBridge: { consumeSessionAttachment: () => null } as never,
    terminalRuntimeOwnerIds: [OWNER], chatRepository: null,
    terminalWorkspaceProjectAdmission: {
      withWorkspace: (_owner: string, _workspace: string, _action: string, run: () => Promise<unknown>) => run(),
    } as never,
    logBestEffortFailure: (context: string, error: unknown) => { console.error(context, error); },
    logUnexpectedWsSendFailure: (context: string, error: unknown) => { console.error(context, error); },
  };
  const app = new Hono();
  const ws = createNodeWebSocket({ app });
  const getPrincipal = () => ({ userId: OWNER, source: "jwt" as const });
  registerTerminalWebSocketRoutes({
    ...sessionDeps, app, upgradeWebSocket: ws.upgradeWebSocket, getPrincipal,
    captureTerminalEvent: () => {}, logUnexpectedJsonParseFailure: () => {},
  });
  const appOs = registerAppOsSocket({
    app, upgradeWebSocket: ws.upgradeWebSocket, authorize, resolveIdentity: async (name) => name,
    resolveOwner: () => ({ ok: true, principal: getPrincipal() }),
    onGrantsChanged: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    terminalEvents: events,
    terminal: { ...sessionDeps, telemetry: { attachRequest() {}, inputOverflow() {}, runtimeError() {}, close() {} } },
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  cleanup.push(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));
  cleanup.push(() => appOs.close());
  ws.injectWebSocket(server);
  if (!server.listening) await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listener");
  const connect = async (path: string) => {
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}${path}`);
    cleanup.push(() => socket.terminate());
    const messages: unknown[] = [];
    socket.on("message", (data) => { messages.push(JSON.parse(String(data))); });
    await once(socket, "open");
    return { socket, messages, send: (frame: unknown) => { socket.send(JSON.stringify(frame)); } };
  };
  return { ref: { workspaceId: workspace.id, tabId: tab.id }, client, connect, authorize, revoke: (app: string) => { for (const listener of listeners) listener(app); } };
}

/** Terminal text of one stream, through the host's own frame schema and assembler. */
function screenOf(messages: unknown[], id: string): string {
  const assembler = createAppOsChunkAssembler(id);
  let text = "";
  for (const message of messages) {
    const frame: AppOsServerFrame = AppOsServerFrameSchema.parse(message);
    let event: unknown;
    if (frame.type === "event" && frame.id === id) event = frame.event;
    if (frame.type === "chunk" && frame.id === id) {
      const result = assembler.push(frame);
      if (result.done) event = result.event;
    }
    const { data, ansi } = (event ?? {}) as { data?: string; ansi?: string };
    text += data ?? ansi ?? "";
  }
  return text;
}

it("runs a command for an app, stops it on revoke, and leaves the tab to the built-in Terminal", async () => {
  const gateway = await startGateway();
  const app = await gateway.connect(`/ws/app-os?app=my-terminal&installation=${"a".repeat(64)}`);
  app.send({ type: "open", id: "t", operation: "terminal.tab.attach", input: { ref: gateway.ref, mode: "control", cols: 80, rows: 24 } });
  await vi.waitFor(() => expect(app.messages).toContainEqual({ type: "opened", id: "t" }), { timeout: 15_000 });
  // The typed command never contains the joined marker, so only real output can match.
  app.send({ type: "data", id: "t", frame: { type: "input", data: "printf 'app-os-%s\\n' ok\r" } });
  await vi.waitFor(() => expect(screenOf(app.messages, "t")).toContain("app-os-ok"), { timeout: 20_000, interval: 100 });

  gateway.authorize.mockResolvedValue(appOsFailure("approval_required", "terminal.control", "a".repeat(64)) as never);
  gateway.revoke("my-terminal");
  app.send({ type: "data", id: "t", frame: { type: "input", data: "printf 'after-%s\\n' revoke\r" } });
  await vi.waitFor(() => expect(app.messages).toContainEqual({ type: "closed", id: "t", reason: "denied" }));

  const query = new URLSearchParams({ ...gateway.ref, client: "browser", lease: "exclusive", cols: "80", rows: "24" });
  const builtIn = await gateway.connect(`/ws/terminal/tab?${query}`);
  const text = () => builtIn.messages.map((frame) => {
    const { data, ansi } = frame as { data?: string; ansi?: string };
    return data ?? ansi ?? "";
  }).join("");
  await vi.waitFor(() => expect(builtIn.messages).toContainEqual(expect.objectContaining({ type: "replay-end" })), { timeout: 15_000 });
  builtIn.send({ type: "input", terminalRef: gateway.ref, data: "printf 'built-in-%s\\n' ok\r" });
  await vi.waitFor(() => expect(text()).toContain("built-in-ok"), { timeout: 20_000, interval: 100 });
  expect(text()).not.toContain("after-revoke");
  const [workspace] = await gateway.client.listWorkspaces();
  expect(workspace!.tabs.map(({ id, status }) => ({ id, status }))).toEqual([{ id: gateway.ref.tabId, status: "running" }]);
}, 60_000);
