import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { WebSocket } from "ws";
import { VoiceServerFrameSchema, type VoiceServerFrame } from "@matrix-os/contracts/voice-session";
import { authMiddleware } from "../../../../packages/gateway/src/auth.js";
import { requireRequestPrincipal } from "../../../../packages/gateway/src/request-principal.js";
import { createVoiceRuntime } from "../../../../packages/gateway/src/voice/live/runtime.js";
import { registerVoiceSessionWebSocket } from "../../../../packages/gateway/src/voice/live/ws.js";

const OWNER = "voice-owner";
const TOKEN = "v".repeat(48);
const savedEnv = { ...process.env };
const cleanup: Array<() => Promise<void> | void> = [];
const ENV_ON = { NODE_ENV: "test", MATRIX_FLAGS: "all" };

beforeEach(() => {
  process.env.MATRIX_AUTH_TOKEN = TOKEN;
  process.env.MATRIX_USER_ID = OWNER;
});
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  process.env = { ...savedEnv };
});

function runtime(env: NodeJS.ProcessEnv = ENV_ON, isOwner = true) {
  const voice = createVoiceRuntime({ env, getPrincipal: (c) => requireRequestPrincipal(c), isOwner: () => isOwner });
  cleanup.push(() => voice.shutdown());
  return voice;
}

async function gateway(env: NodeJS.ProcessEnv = ENV_ON) {
  const voice = runtime(env);
  const app = new Hono();
  const ws = createNodeWebSocket({ app });
  app.use("*", authMiddleware(TOKEN));
  app.route("/api/voice", voice.routes);
  registerVoiceSessionWebSocket({ app, upgradeWebSocket: ws.upgradeWebSocket, runtime: voice });
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  ws.injectWebSocket(server);
  if (!server.listening) await once(server, "listening");
  cleanup.push(() => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listener");
  return { port: address.port, voice };
}

async function createSession(port: number, extra: Record<string, unknown> = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/api/voice/sessions`, {
    method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ turnMode: "hands_free", surface: "web_desktop", ...extra }), signal: AbortSignal.timeout(5_000),
  });
  return { status: response.status, body: await response.json() as { ticket: string; sessionId: string } };
}

function connect(port: number, ticket: string, auth = true) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/voice/session?ticket=${encodeURIComponent(ticket)}`, { headers: auth ? { Authorization: `Bearer ${TOKEN}` } : {} });
  const frames: VoiceServerFrame[] = [];
  const state = { status: null as number | null, closed: false };
  socket.on("message", (data) => { frames.push(VoiceServerFrameSchema.parse(JSON.parse(String(data)))); });
  socket.on("unexpected-response", (_request, response) => { state.status = response.statusCode ?? null; socket.terminate(); state.closed = true; });
  socket.on("close", () => { state.closed = true; });
  socket.on("error", () => { state.closed = true; });
  cleanup.push(() => { if (!state.closed) socket.terminate(); });
  // Resolves when the socket opens, or when the server refuses the upgrade (state.status says which).
  const opened = new Promise<void>((resolve) => {
    socket.once("open", () => resolve());
    socket.once("close", () => resolve());
  });
  return { socket, frames, state, opened };
}

describe("voice session routes and socket (real Hono route, real ws client)", () => {
  it("opens a session with a ticket and reaches ready after start", async () => {
    const { port } = await gateway();
    const created = await createSession(port);
    expect(created.status).toBe(201);
    const client = connect(port, created.body.ticket);
    await client.opened;
    client.socket.send(JSON.stringify({ type: "start", turnMode: "hands_free", input: { codec: "pcm_s16le", sampleRateHz: 16000 } }));
    await expect.poll(() => client.frames.find((frame) => frame.type === "ready")).toMatchObject({ sessionId: created.body.sessionId });
  });

  it("closes a replayed ticket with invalid_ticket before reading audio", async () => {
    const { port } = await gateway();
    const created = await createSession(port);
    const first = connect(port, created.body.ticket);
    await first.opened;
    const replay = connect(port, created.body.ticket);
    await expect.poll(() => replay.state.closed).toBe(true);
    expect(replay.frames).toEqual([expect.objectContaining({ type: "error", code: "invalid_ticket" })]);
  });

  it("still requires the gateway's own auth on the upgrade", async () => {
    const { port } = await gateway();
    const created = await createSession(port);
    const anonymous = connect(port, created.body.ticket, false);
    await expect.poll(() => anonymous.state.status).toBe(401);
  });

  it("runs an owner interview on a registered brief over the same ticket, socket and answer path", async () => {
    const { port, voice } = await gateway();
    expect((await createSession(port, { mode: "interview", briefId: "her-life" })).status).toBe(400);
    expect((await createSession(port, { mode: "interview", briefId: "Her Life!" })).status).toBe(400);
    voice.registerBrief("her-life");
    const answers: unknown[] = [];
    voice.onInterviewAnswer((answer) => answers.push(answer));
    const created = await createSession(port, { mode: "interview", briefId: "her-life" });
    expect(created.status).toBe(201);
    const client = connect(port, created.body.ticket);
    await client.opened;
    client.socket.send(JSON.stringify({ type: "start", turnMode: "hands_free", input: { codec: "pcm_s16le", sampleRateHz: 16000 } }));
    await expect.poll(() => client.frames.some((frame) => frame.type === "ready")).toBe(true);
    client.socket.send(JSON.stringify({ type: "text_input", text: "I live with Sam" }));
    await expect.poll(() => answers).toEqual([expect.objectContaining({ ownerId: OWNER, briefId: "her-life", answer: "I live with Sam", source: "typed" })]);
    // One talk or interview session per owner: a new talk session supersedes the interview.
    const talk = await createSession(port);
    const second = connect(port, talk.body.ticket);
    await second.opened;
    await expect.poll(() => client.frames.at(-1)).toMatchObject({ type: "ended", reason: "superseded" });
  });

  it("answers 503 unavailable, never 404, with the flag off", async () => {
    const { port } = await gateway({ NODE_ENV: "test" });
    const response = await fetch(`http://127.0.0.1:${port}/api/voice/capabilities`, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(5_000) });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
  });
});

describe("voice routes", () => {
  const headers = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" };
  function app(env: NodeJS.ProcessEnv = ENV_ON, isOwner = true) {
    const voice = runtime(env, isOwner);
    const hono = new Hono();
    hono.use("*", authMiddleware(TOKEN));
    hono.route("/api/voice", voice.routes);
    return { hono, voice };
  }
  const post = (hono: Hono, body: unknown) => hono.request("/api/voice/sessions", { method: "POST", headers, body: JSON.stringify(body) });

  it("reports talk as available with the four personas and the mock adapter", async () => {
    const response = await app().hono.request("/api/voice/capabilities", { headers });
    expect(response.status).toBe(200);
    const body = await response.json() as { talk: { status: string; personas: Array<{ id: string }> } };
    expect(body.talk.status).toBe("available");
    expect(body.talk.personas.map((persona) => persona.id)).toEqual(["juniper", "sage", "ember", "atlas"]);
  });

  it("reports talk unavailable in production until a real adapter exists, and never leaks a provider name", async () => {
    const response = await app({ NODE_ENV: "production", MATRIX_FLAGS: "all", PLATFORM_INTERNAL_URL: "http://platform" }).hono.request("/api/voice/capabilities", { headers });
    const text = await response.text();
    expect(JSON.parse(text).talk).toMatchObject({ status: "unavailable", reason: "policy" });
    expect(text.toLowerCase()).not.toMatch(/gemini|openai|google/);
  });

  it("refuses collaborators with 403", async () => {
    const response = await app(ENV_ON, false).hono.request("/api/voice/capabilities", { headers });
    expect(response.status).toBe(403);
  });

  it("rate-limits session creation at 10 a minute and creates no session before the socket opens", async () => {
    const { hono, voice } = app();
    const statuses: number[] = [];
    for (let index = 0; index < 11; index += 1) statuses.push((await post(hono, { turnMode: "push_to_talk", surface: "electron_desktop" })).status);
    expect(statuses.slice(0, 10).every((status) => status === 201)).toBe(true);
    expect(statuses[10]).toBe(429);
    expect(voice.registry.size()).toBe(0);
  });

  it("validates the body and the session id", async () => {
    const { hono } = app();
    expect((await post(hono, { turnMode: "sideways", surface: "web_desktop" })).status).toBe(400);
    expect((await post(hono, { turnMode: "hands_free", surface: "web_desktop", briefId: "b1" })).status).toBe(400);
    expect((await post(hono, { turnMode: "hands_free", surface: "web_desktop", extra: 1 })).status).toBe(400);
    expect((await hono.request("/api/voice/sessions/../../etc", { method: "DELETE", headers })).status).not.toBe(204);
    expect((await hono.request("/api/voice/sessions/vs_abc", { method: "DELETE", headers })).status).toBe(204);
  });
});
