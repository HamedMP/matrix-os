import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { AppOsServerFrameSchema, type AppOsServerFrame } from "@matrix-os/contracts/app-os";
import { TerminalRuntimeSocketServer, TerminalWorkspaceStore } from "../../../packages/terminal-runtime/src/index.js";
import { jwtHeaders, stubManagedEnv, TOKEN } from "../../gateway/app-os/gateway.js";
import { createUnixSocketTempDir } from "../../helpers/unix-socket-temp.js";
import { startTestGateway, type TestGateway } from "../fixtures/gateway.js";

// Fault detected: the stream socket is not wired into the real gateway with its owner check, approvals, revocation and terminal services.
// Real: gateway, authentication, HTTP, WebSockets, approvals file, workspace store, runtime client and runtime socket. Fake: the pane behind it.
const APP = "tools/lite";
let gateway: TestGateway;
let directory: string;
let runtimeServer: TerminalRuntimeSocketServer;
let ref: { workspaceId: string; tabId: string };
let bearer: string;
const typed: string[] = [];
const sockets: WebSocket[] = [];

beforeAll(async () => {
  directory = await createUnixSocketTempDir();
  const store = new TerminalWorkspaceStore({ homePath: directory });
  const workspace = await store.ensureWorkspace();
  const tab = await store.createTab(workspace.id, { name: "build", cwd: "", accessScope: "owner" });
  ref = { workspaceId: workspace.id, tabId: tab.id };
  const socketPath = join(directory, "runtime.sock");
  runtimeServer = new TerminalRuntimeSocketServer({ socketPath, runtime: {
    listWorkspaces: () => store.listWorkspaces(),
    getSnapshot: async () => undefined,
    resize: async () => (await store.listWorkspaces())[0]!,
    attach: async () => ({
      write: async (data: string | Uint8Array) => { typed.push(Buffer.from(data as Uint8Array).toString()); },
      touch: () => undefined,
      detach: async () => undefined,
    }),
  } as never });
  await runtimeServer.start();
  stubManagedEnv({ MATRIX_TERMINAL_RUNTIME_SOCKET: socketPath });
  bearer = (await jwtHeaders()).authorization!;
  gateway = await startTestGateway({ authToken: TOKEN });
  const app = join(gateway.homePath, "apps", APP);
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "matrix.json"), JSON.stringify({
    name: "Terminal Lite", slug: "lite", version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0",
    scope: "personal", listingTrust: "first_party", permissions: ["terminal.list", "terminal.control"],
  }));
  // The app index is cached for one second.
  await new Promise((resolve) => setTimeout(resolve, 1_100));
}, 60_000);
afterAll(async () => {
  for (const socket of sockets) socket.terminate();
  try { await gateway?.close(); }
  finally {
    await runtimeServer?.close();
    vi.unstubAllEnvs();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

async function request(method: string, path: string, body?: unknown) {
  const response = await fetch(`${gateway.url}${path}`, {
    method, headers: { authorization: bearer, "content-type": "application/json" }, signal: AbortSignal.timeout(10_000),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}
function connect(token: string) {
  const query = new URLSearchParams({ app: APP, token });
  const socket = new WebSocket(`${gateway.url.replace("http", "ws")}/ws/app-os?${query}`);
  sockets.push(socket);
  return socket;
}
const ok = (result: unknown) => ({ status: 200, body: { ok: true, result } });

it("approves a nested app, streams its terminal, and closes the stream when the approval is removed", async () => {
  const ask = () => request("POST", "/api/app-os/call", { app: APP, operation: "permissions.request", input: { scope: "terminal.control" } });
  const asked = await ask();
  expect(asked).toMatchObject({ status: 200, body: { ok: false, error: { code: "approval_required", scope: "terminal.control" } } });

  const socket = connect(bearer.slice("Bearer ".length));
  const frames: AppOsServerFrame[] = [];
  socket.on("message", (data) => { frames.push(AppOsServerFrameSchema.parse(JSON.parse(String(data)))); });
  await vi.waitFor(() => expect(frames).toEqual([{ type: "ready" }]), { timeout: 10_000 });
  const send = (frame: object) => socket.send(JSON.stringify(frame));
  const attach = (id: string) => send({ type: "open", id, operation: "terminal.tab.attach", input: { ref, mode: "control", cols: 80, rows: 24 } });

  // Opening a stream carries the same approval request as a call.
  attach("early");
  await vi.waitFor(() => expect(frames).toContainEqual({ type: "error", id: "early", error: asked.body.error }));
  expect(await request("POST", "/api/app-grants", { app: APP, scope: "terminal.control", installation: asked.body.error.installation })).toEqual(ok(null));
  expect(await ask()).toEqual(ok({ granted: true }));

  send({ type: "open", id: "names", operation: "terminal.events", input: {} });
  attach("tab");
  await vi.waitFor(() => {
    expect(frames).toContainEqual({ type: "opened", id: "tab" });
    expect(frames).toContainEqual(expect.objectContaining({ type: "event", id: "names", event: expect.objectContaining({
      type: "snapshot", tabs: [{ ref, name: "build", state: "live" }],
    }) }));
  }, { timeout: 15_000 });
  send({ type: "data", id: "tab", frame: { type: "input", data: "ls\r" } });
  await vi.waitFor(() => expect(typed.join("")).toBe("ls\r"), { timeout: 10_000 });

  expect(await request("DELETE", `/api/app-grants/${encodeURIComponent(APP)}/terminal.control`)).toEqual(ok(null));
  send({ type: "data", id: "tab", frame: { type: "input", data: "late\r" } });
  await vi.waitFor(() => expect(frames).toContainEqual({ type: "closed", id: "tab", reason: "denied" }), { timeout: 6_000 });
  expect(typed.join("")).toBe("ls\r");
  // Names need no approval, so that stream stays.
  expect(frames.filter((frame) => frame.type === "closed")).toHaveLength(1);
}, 60_000);

it("refuses a query token that is not the owner's session", async () => {
  const other = (await jwtHeaders("user_other")).authorization!.slice("Bearer ".length);
  for (const [token, status] of [[TOKEN, 403], [other, 403], ["wrong", 401]] as const) {
    const socket = connect(token);
    socket.on("error", () => { /* The refused upgrade is checked below. */ });
    const [, response] = await once(socket, "unexpected-response") as [unknown, { statusCode: number }];
    expect(response.statusCode).toBe(status);
  }
});
