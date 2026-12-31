import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { APP_OS_ERROR_MESSAGES, MAX_APP_OS_CLIENT_FRAME_BYTES, AppOsServerFrameSchema, type AppOsServerFrame } from "@matrix-os/contracts/app-os";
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

function installApp(): void {
  const app = join(gateway.homePath, "apps", APP);
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "matrix.json"), JSON.stringify({
    name: "Terminal Lite", slug: "lite", version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0",
    scope: "personal", listingTrust: "first_party", permissions: ["terminal.list", "terminal.control"],
  }));
}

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
  installApp();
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
function connect(token: string, installation: string) {
  const query = new URLSearchParams({ app: APP, installation, token });
  const socket = new WebSocket(`${gateway.url.replace("http", "ws")}/ws/app-os?${query}`);
  sockets.push(socket);
  return socket;
}
const ok = (result: unknown) => ({ status: 200, body: { ok: true, result } });

/** One window of the app as its host opens it: the installation first, then the document's calls and its socket. */
async function openWindow() {
  const described = await request("POST", "/api/app-os/call", { app: APP, operation: "os.describe", input: {} });
  const installation = described.body.result.installation as string;
  expect(installation).toMatch(/^[a-f0-9]{64}$/);
  const socket = connect(bearer.slice("Bearer ".length), installation);
  const frames: AppOsServerFrame[] = [];
  socket.on("message", (data) => { frames.push(AppOsServerFrameSchema.parse(JSON.parse(String(data)))); });
  await vi.waitFor(() => expect(frames).toEqual([{ type: "ready" }]), { timeout: 10_000 });
  const send = (frame: object) => socket.send(JSON.stringify(frame));
  return {
    installation, frames, send,
    call: (operation: string, input: unknown) => request("POST", "/api/app-os/call", { app: APP, operation, input, installation }),
    approve: () => request("POST", "/api/app-grants", { app: APP, scope: "terminal.control", installation }),
    attach: (id: string) => send({ type: "open", id, operation: "terminal.tab.attach", input: { ref, mode: "control", cols: 80, rows: 24 } }),
    type: (id: string, data: string) => send({ type: "data", id, frame: { type: "input", data } }),
  };
}

it("approves a nested app, streams its terminal, and closes the stream when the approval is removed", async () => {
  const { installation, frames, send, call, approve, attach, type } = await openWindow();
  const ask = () => call("permissions.request", { scope: "terminal.control" });
  const asked = await ask();
  expect(asked).toMatchObject({ status: 200, body: { ok: false, error: { code: "approval_required", scope: "terminal.control", installation } } });

  // Opening a stream carries the same approval request as a call.
  attach("early");
  await vi.waitFor(() => expect(frames).toContainEqual({ type: "error", id: "early", error: asked.body.error }));
  expect(await approve()).toEqual(ok(null));
  expect(await ask()).toEqual(ok({ granted: true }));

  send({ type: "open", id: "names", operation: "terminal.events", input: {} });
  attach("tab");
  await vi.waitFor(() => {
    expect(frames).toContainEqual({ type: "opened", id: "tab" });
    expect(frames).toContainEqual(expect.objectContaining({ type: "event", id: "names", event: expect.objectContaining({
      type: "snapshot", tabs: [{ ref, name: "build", state: "live" }],
    }) }));
  }, { timeout: 15_000 });
  type("tab", "ls\r");
  await vi.waitFor(() => expect(typed.join("")).toBe("ls\r"), { timeout: 10_000 });

  expect(await request("DELETE", `/api/app-grants/${encodeURIComponent(APP)}/terminal.control`)).toEqual(ok(null));
  type("tab", "late\r");
  await vi.waitFor(() => expect(frames).toContainEqual({ type: "closed", id: "tab", reason: "denied" }), { timeout: 6_000 });
  expect(typed.join("")).toBe("ls\r");
  // Names need no approval, so that stream stays.
  expect(frames.filter((frame) => frame.type === "closed")).toHaveLength(1);
}, 60_000);

it("refuses the calls and streams of a replaced app's window, and serves the new one's", async () => {
  typed.length = 0;
  const before = await openWindow();
  expect(await before.approve()).toEqual(ok(null));
  before.attach("tab");
  before.send({ type: "open", id: "names", operation: "terminal.events", input: {} });
  await vi.waitFor(() => {
    for (const id of ["tab", "names"]) expect(before.frames).toContainEqual({ type: "opened", id });
  }, { timeout: 15_000 });

  await rename(join(gateway.homePath, "apps", APP), join(gateway.homePath, "replaced"));
  installApp();
  const conflict = { code: "conflict", message: APP_OS_ERROR_MESSAGES.conflict };
  expect(await before.call("terminal.tabs.list", {})).toEqual({ status: 200, body: { ok: false, error: conflict } });
  // Nobody announces the replacement, so the timed check finds it, for ordinary scopes too.
  await vi.waitFor(() => {
    for (const id of ["tab", "names"]) expect(before.frames).toContainEqual({ type: "closed", id, reason: "conflict" });
  }, { timeout: 10_000 });

  const after = await openWindow();
  expect(after.installation).not.toBe(before.installation);
  expect(await after.approve()).toEqual(ok(null));
  after.attach("tab");
  await vi.waitFor(() => expect(after.frames).toContainEqual({ type: "opened", id: "tab" }), { timeout: 15_000 });
  // The approval is the successor's alone.
  before.attach("again");
  await vi.waitFor(() => expect(before.frames).toContainEqual({ type: "error", id: "again", error: conflict }));
  expect(await before.call("permissions.request", { scope: "terminal.control" })).toMatchObject({ body: { ok: false, error: conflict } });
  expect(await after.call("permissions.request", { scope: "terminal.control" })).toEqual(ok({ granted: true }));
  before.type("tab", "old\r");
  after.type("tab", "new\r");
  await vi.waitFor(() => expect(typed.join("")).toBe("new\r"), { timeout: 10_000 });
}, 60_000);

it("refuses a query token that is not the owner's session", async () => {
  const other = (await jwtHeaders("user_other")).authorization!.slice("Bearer ".length);
  for (const [token, status] of [[TOKEN, 403], [other, 403], ["wrong", 401]] as const) {
    const socket = connect(token, "0".repeat(64));
    socket.on("error", () => { /* The refused upgrade is checked below. */ });
    const [, response] = await once(socket, "unexpected-response") as [unknown, { statusCode: number }];
    expect(response.statusCode).toBe(status);
  }
});

it("refuses an unfinished oversized message on the gateway's own server", async () => {
  const described = await request("POST", "/api/app-os/call", { app: APP, operation: "os.describe", input: {} });
  const socket = connect(bearer.slice("Bearer ".length), described.body.result.installation);
  await once(socket, "open");
  const closed = once(socket, "close", { signal: AbortSignal.timeout(5_000) });
  const part = "x".repeat(16 * 1024);
  for (let sent = 0; sent <= MAX_APP_OS_CLIENT_FRAME_BYTES; sent += part.length) socket.send(part, { fin: false });
  expect((await closed)[0]).toBe(1009);
});
