import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono, type Context } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { WebSocket } from "ws";
import { LIVE_CONTROL_LIMITS, LiveControlServerFrameSchema, type LiveControlServerFrame } from "../../../packages/contracts/src/live-control.js";
import { createSharedBrowserBroker, type SharedBrowserDriverResult } from "../../../packages/gateway/src/shared-browser/broker.js";
import type { LiveModelEvents } from "../../../packages/gateway/src/live-control/live-model.js";
import { createLiveControlRuntime } from "../../../packages/gateway/src/live-control/runtime.js";
import { MissingRequestPrincipalError } from "../../../packages/gateway/src/request-principal.js";
import { registerLiveControlRoutes } from "../../../packages/gateway/src/server/live-control-routes.js";
import { createLiveControlSettingsStore } from "../../../packages/gateway/src/live-control/settings-store.js";
import { DEFAULT_LIVE_CONTROL_SETTINGS } from "../../../packages/contracts/src/live-control.js";

// Outcome, over a real socket: the owner's words reach the model with the
// screen, the model's command reaches Chrome through the real broker, and the
// owner's client is told. Anyone else gets nothing.
const OWNER = "user_owner";
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function gateway(options: { enabled?: boolean } = {}) {
  const homePath = await mkdtemp(join(tmpdir(), "live-control-routes-"));
  cleanup.push(() => rm(homePath, { recursive: true, force: true }));
  const settings = createLiveControlSettingsStore({ homePath });
  let prompt = "";
  const driver = {
    execute: vi.fn(async (input: { action: string }): Promise<SharedBrowserDriverResult> => (input.action === "snapshot"
      ? { success: true, observationId: `obs-${driver.execute.mock.calls.length}`, title: "Tasks", url: "https://tasks.example/", content: "Tasks",
        elements: [{ ref: "r1", role: "textbox", name: "New task" }, { ref: "r2", role: "button", name: "Add" }] }
      : { success: true })),
    invalidateObservation: vi.fn(), detach: vi.fn(async () => {}),
  };
  const broker = createSharedBrowserBroker({ ownerId: OWNER, driver, setHumanControl: async () => {}, runTtlMs: 60_000, drainTimeoutMs: 100 });
  const model = { sendAudio: vi.fn(), sendText: vi.fn(), sendToolResult: vi.fn(), close: vi.fn() };
  let events: LiveModelEvents | undefined;
  const runtime = createLiveControlRuntime({
    enabled: options.enabled ?? true, ownerId: OWNER, broker, listApps: async () => ["Terminal"], settings,
    connectModel: async (connect) => { events = connect.events; prompt = connect.system; return model; },
  });
  cleanup.push(async () => { await runtime.close(); await broker.close(); });
  const app = new Hono();
  const sockets = createNodeWebSocket({ app });
  registerLiveControlRoutes({
    app, upgradeWebSocket: sockets.upgradeWebSocket, runtime, settings,
    getPrincipal: (c: Context) => {
      const user = new URL(c.req.url).searchParams.get("user");
      if (!user) throw new MissingRequestPrincipalError();
      return { userId: user, source: "jwt" };
    },
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  sockets.injectWebSocket(server);
  if (!server.listening) await once(server, "listening");
  cleanup.push(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listener");
  const origin = `127.0.0.1:${address.port}`;

  async function connect(search: string) {
    const socket = new WebSocket(`ws://${origin}/ws/live-control?${search}`);
    cleanup.push(() => socket.terminate());
    const frames: LiveControlServerFrame[] = [];
    let closeCode: number | undefined;
    socket.on("message", (data) => { frames.push(LiveControlServerFrameSchema.parse(JSON.parse(String(data)))); });
    socket.on("close", (code) => { closeCode = code; });
    await once(socket, "open");
    const until = (type: LiveControlServerFrame["type"]) => vi.waitFor(() => {
      const found = frames.find((frame) => frame.type === type);
      if (!found) throw new Error(`no ${type} frame yet: ${JSON.stringify(frames)}`);
      return found;
    }, { timeout: 2000 });
    return { socket, frames, until, send: (frame: unknown) => socket.send(typeof frame === "string" ? frame : JSON.stringify(frame)), closed: () => vi.waitFor(() => { if (closeCode === undefined) throw new Error("still open"); return closeCode; }, { timeout: 2000 }) };
  }
  const settingsRequest = (search: string, init?: RequestInit) => fetch(`http://${origin}/api/live-control/settings?${search}`, { ...init, signal: AbortSignal.timeout(2000) });
  return { connect, driver, model, broker, prompt: () => prompt, settingsRequest, events: () => events!, capabilities: (search: string) => fetch(`http://${origin}/api/live-control/capabilities?${search}`, { signal: AbortSignal.timeout(2000) }) };
}

describe("Live Control over the gateway", () => {
  it("tells only the owner whether Live Control is available", async () => {
    const g = await gateway();
    const owner = await g.capabilities(`user=${OWNER}`);
    expect(owner.status).toBe(200);
    expect(await owner.json()).toEqual({ status: "ready", screens: ["matrix_browser", "mac"] });
    expect((await g.capabilities("user=user_other")).status).toBe(403);
    expect((await g.capabilities("")).status).toBe(401);
  });

  it("carries a typed request to the model and the model's command to Chrome", async () => {
    const g = await gateway();
    const client = await g.connect(`user=${OWNER}`);
    client.send({ type: "start", screen: "matrix_browser" });
    await client.until("ready");
    client.send({ type: "text", text: "add buy milk" });
    await vi.waitFor(() => expect(g.model.sendText).toHaveBeenCalledOnce());
    expect(g.model.sendText.mock.calls[0]![0]).toContain('#1 button "Add"');
    g.events().toolCall({ id: "c1", name: "act", args: { lines: ["click #1"] } });
    const command = await client.until("command");
    expect(command).toMatchObject({ command: { kind: "click", element: 1 }, element: { name: "Add" } });
    await vi.waitFor(() => expect(g.model.sendToolResult).toHaveBeenCalledOnce());
    expect(g.driver.execute.mock.calls.map((call) => (call[0] as { action: string; ref?: string }).ref ?? (call[0] as { action: string }).action))
      // Tabs, read and picture for the request, a fresh read before the click, then the same three for the result.
      .toEqual(["tabs", "snapshot", "capture", "snapshot", "r2", "tabs", "snapshot", "capture"]);
    expect(g.broker.status().run).toMatchObject({ harness: "live_control" });
    client.send({ type: "end" });
    expect(await client.until("ended")).toEqual({ type: "ended", reason: "stopped" });
    await vi.waitFor(() => expect(g.broker.status()).toMatchObject({ phase: "idle", run: null }));
  });

  it("lets a client that offers its desktop have the model open an app there and read it", async () => {
    const g = await gateway();
    const client = await g.connect(`user=${OWNER}`);
    client.send({ type: "start", screen: "matrix_browser", desktop: true, apps: ["Chat", "Files"] });
    await client.until("ready");
    expect(g.prompt()).toContain("Matrix apps you can open by name: Chat, Files");
    g.events().toolCall({ id: "c1", name: "act", args: { lines: ['open "Chat"'] } });
    const action = await client.until("shell.action");
    expect(action).toMatchObject({ kind: "open", target: "Chat" });
    client.send({ type: "shell.result", actionId: action.type === "shell.action" ? action.actionId : "", ok: true });
    // The result's screen is now the desktop, which only this client can read.
    const ask = await client.until("screen.observe");
    client.send({ type: "screen.reading", requestId: ask.type === "screen.observe" ? ask.requestId : "", reading: { id: "d1", title: "Matrix desktop", text: "What should we build today?", elements: [{ index: 0, role: "textbox", name: "Message" }] } });
    await vi.waitFor(() => expect(g.model.sendToolResult).toHaveBeenCalledOnce());
    const result = g.model.sendToolResult.mock.calls[0]![2] as { results: string[]; screen: string };
    expect(result.results).toEqual(['open "Chat" -> ok']);
    expect(result.screen).toContain("Showing: the Matrix desktop");
    expect(result.screen).toContain('#0 textbox "Message"');
    expect(result.screen).toContain("What should we build today?");
    client.send({ type: "end" });
    await client.until("ended");
  });

  it("stops listening and releases Chrome the moment the owner's client disconnects", async () => {
    const g = await gateway();
    const client = await g.connect(`user=${OWNER}`);
    client.send({ type: "start", screen: "matrix_browser" });
    await client.until("ready");
    client.send({ type: "text", text: "what is on this page" });
    await vi.waitFor(() => expect(g.broker.status().run).not.toBeNull());
    client.socket.close();
    await vi.waitFor(() => expect(g.model.close).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(g.broker.status()).toMatchObject({ phase: "idle", run: null }));
  });

  it("refuses anyone who is not the owner and never opens a session for them", async () => {
    const g = await gateway();
    const stranger = await g.connect("user=user_other");
    expect(await stranger.until("error")).toEqual({ type: "error", code: "refused" });
    expect(await stranger.closed()).toBe(1008);
    stranger.send({ type: "start", screen: "matrix_browser" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(g.model.sendText).not.toHaveBeenCalled();
    expect(g.broker.status().run).toBeNull();
  });

  it.each([
    ["not json", "{nope"],
    ["an unknown frame", JSON.stringify({ type: "evaluate", expression: "document.cookie" })],
    ["an extra field", JSON.stringify({ type: "text", text: "hi", ownerId: "someone-else" })],
    ["an oversized frame", JSON.stringify({ type: "text", text: "x".repeat(LIVE_CONTROL_LIMITS.clientFrameMaxBytes) })],
  ])("closes the socket on %s", async (_name, payload) => {
    const g = await gateway();
    const client = await g.connect(`user=${OWNER}`);
    client.send(payload);
    expect(await client.until("error")).toEqual({ type: "error", code: "invalid_frame" });
    expect(await client.closed()).toBe(1008);
  });

  it("ends at once as unavailable when the feature is off", async () => {
    const g = await gateway({ enabled: false });
    expect(await (await g.capabilities(`user=${OWNER}`)).json()).toEqual({ status: "unavailable", reason: "disabled", screens: [] });
    const client = await g.connect(`user=${OWNER}`);
    client.send({ type: "start", screen: "matrix_browser" });
    expect(await client.until("ended")).toEqual({ type: "ended", reason: "unavailable" });
  });

  it("saves the owner's settings and uses them in the next session", async () => {
    const g = await gateway();
    const json = { "content-type": "application/json" };
    expect(await (await g.settingsRequest(`user=${OWNER}`)).json()).toEqual(DEFAULT_LIVE_CONTROL_SETTINGS);
    const saved = await g.settingsRequest(`user=${OWNER}`, { method: "PUT", headers: json, body: JSON.stringify({ ...DEFAULT_LIVE_CONTROL_SETTINGS, instructions: "Use Apple Mail for email." }) });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ revision: 1, instructions: "Use Apple Mail for email." });
    const client = await g.connect(`user=${OWNER}`);
    client.send({ type: "start", screen: "matrix_browser" });
    await client.until("ready");
    expect(g.prompt()).toContain("Use Apple Mail for email.");
  });

  it("refuses settings from anyone else, a stale revision, a bad shape and an oversized body", async () => {
    const g = await gateway();
    const json = { "content-type": "application/json" };
    const put = (search: string, body: unknown) => g.settingsRequest(search, { method: "PUT", headers: json, body: typeof body === "string" ? body : JSON.stringify(body) });
    expect((await g.settingsRequest("user=user_other")).status).toBe(403);
    expect((await put("user=user_other", DEFAULT_LIVE_CONTROL_SETTINGS)).status).toBe(403);
    expect((await put("", DEFAULT_LIVE_CONTROL_SETTINGS)).status).toBe(401);
    expect((await put(`user=${OWNER}`, { ...DEFAULT_LIVE_CONTROL_SETTINGS, actionSpeed: "ludicrous" })).status).toBe(400);
    expect((await put(`user=${OWNER}`, "{nope")).status).toBe(400);
    expect((await put(`user=${OWNER}`, { ...DEFAULT_LIVE_CONTROL_SETTINGS, instructions: "x".repeat(9000) })).status).toBe(413);
    expect((await put(`user=${OWNER}`, { ...DEFAULT_LIVE_CONTROL_SETTINGS, voiceReplies: true })).status).toBe(200);
    expect((await put(`user=${OWNER}`, { ...DEFAULT_LIVE_CONTROL_SETTINGS, actionSpeed: "fast" })).status).toBe(409);
    expect(await (await g.settingsRequest(`user=${OWNER}`)).json()).toMatchObject({ revision: 1, voiceReplies: true, actionSpeed: "balanced" });
  });
});
