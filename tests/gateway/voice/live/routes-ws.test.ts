import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { connect as connectTcp } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { WebSocket } from "ws";
import { VOICE_SESSION_LIMITS, VoiceServerFrameSchema, type VoiceServerFrame } from "@matrix-os/contracts/voice-session";
import { authMiddleware } from "../../../../packages/gateway/src/auth.js";
import { requireRequestPrincipal } from "../../../../packages/gateway/src/request-principal.js";
import { DEFAULT_VOICE_PREFERENCES, type VoicePreferences } from "@matrix-os/contracts/voice-preferences";
import { createVoiceRuntime, type VoiceRuntimeOptions } from "../../../../packages/gateway/src/voice/live/runtime.js";
import type { VoiceMediaAdapter } from "../../../../packages/gateway/src/voice/live/adapter.js";
import type { VoicePreferencesStore } from "../../../../packages/gateway/src/voice/preferences-store.js";
import { limitInboundMessageBytes, registerVoiceSessionWebSocket } from "../../../../packages/gateway/src/voice/live/ws.js";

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

type RuntimeExtras = Pick<VoiceRuntimeOptions, "adapter" | "preferences">;

function runtime(env: NodeJS.ProcessEnv = ENV_ON, isOwner = true, extras: RuntimeExtras = {}) {
  const voice = createVoiceRuntime({ env, getPrincipal: (c) => requireRequestPrincipal(c), isOwner: () => isOwner, ...extras });
  cleanup.push(() => voice.shutdown());
  return voice;
}

/** An adapter that records what each session was connected with. */
function recordingAdapter() {
  const connects: Array<Pick<Parameters<VoiceMediaAdapter["connect"]>[0], "persona" | "locale" | "turnMode" | "interruptBySpeaking">> = [];
  const adapter: VoiceMediaAdapter = {
    id: "mock", audioLocality: "cloud", supportsSpeed: false, outputSampleRateHz: 16000,
    connect: async ({ persona, locale, turnMode, interruptBySpeaking }) => {
      connects.push({ persona, locale, turnMode, interruptBySpeaking });
      return { sendAudio: () => undefined, setCapture: () => undefined, sendText: () => undefined, interrupt: () => undefined, say: () => undefined, close: () => undefined };
    },
  };
  return { adapter, connects };
}

function savedPreferences(talk: Partial<VoicePreferences["talk"]>, fail = false): VoicePreferencesStore {
  return {
    load: async () => { if (fail) throw new Error("disk gone"); return { ...DEFAULT_VOICE_PREFERENCES, talk: { ...DEFAULT_VOICE_PREFERENCES.talk, ...talk } }; },
    update: async () => { throw new Error("not used"); },
  };
}

async function gateway(env: NodeJS.ProcessEnv = ENV_ON, isOwner = true, extras: RuntimeExtras = {}) {
  const voice = runtime(env, isOwner, extras);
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

/**
 * A hand-written WebSocket handshake on a plain TCP socket, so a test can send a
 * frame header that declares a length without ever sending that much payload.
 */
async function connectRaw(port: number, ticket: string, withHandshake: Buffer = Buffer.alloc(0)) {
  const socket = connectTcp({ port, host: "127.0.0.1" });
  const state = { received: Buffer.alloc(0), failed: false };
  socket.on("data", (chunk: Buffer) => { state.received = Buffer.concat([state.received, chunk]); });
  socket.on("error", () => { state.failed = true; });
  cleanup.push(() => { socket.destroy(); });
  await once(socket, "connect");
  socket.write(Buffer.concat([Buffer.from([
    `GET /ws/voice/session?ticket=${encodeURIComponent(ticket)} HTTP/1.1`, `Host: 127.0.0.1:${port}`, "Upgrade: websocket", "Connection: Upgrade",
    `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`, "Sec-WebSocket-Version: 13", `Authorization: Bearer ${TOKEN}`, "", "",
  ].join("\r\n")), withHandshake]));
  await expect.poll(() => state.received.includes("\r\n\r\n")).toBe(true);
  const bodyStart = state.received.indexOf("\r\n\r\n") + 4;
  expect(state.received.subarray(0, 12).toString()).toBe("HTTP/1.1 101");
  /** The status code of the server's close frame, or null while it has not sent one. */
  const closeCode = (): number | null => {
    const bytes = state.received.subarray(bodyStart);
    for (let offset = 0; offset + 2 <= bytes.length;) {
      const short = bytes[offset + 1]! & 0x7f;
      const headerBytes = short === 126 ? 4 : 2;
      if (short === 127 || offset + headerBytes > bytes.length) return null;
      const length = short === 126 ? bytes.readUInt16BE(offset + 2) : short;
      if ((bytes[offset]! & 0x0f) === 0x08) return offset + headerBytes + 2 <= bytes.length ? bytes.readUInt16BE(offset + headerBytes) : null;
      offset += headerBytes + length;
    }
    return null;
  };
  return { socket, closeCode };
}

/** A masked client text-frame header declaring `declaredBytes` of payload (64-bit length form). */
function textFrameHeader(declaredBytes: number): Buffer {
  const header = Buffer.alloc(14);
  header[0] = 0x81;
  header[1] = 0x80 | 127;
  header.writeBigUInt64BE(BigInt(declaredBytes), 2);
  randomBytes(4).copy(header, 10);
  return header;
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

  const START = JSON.stringify({ type: "start", turnMode: "hands_free", input: { codec: "pcm_s16le", sampleRateHz: 16000 } });

  it("admits a respondent who does not own the computer on the ticket issued to them, once", async () => {
    // The connecting principal (`voice-owner` from the gateway's auth) is not this computer's owner.
    const { port, voice } = await gateway(ENV_ON, false);
    expect((await createSession(port)).status).toBe(403);
    voice.registerBrief("guest-brief");
    const answers: unknown[] = [];
    voice.onInterviewAnswer((answer) => answers.push(answer));
    const granted = voice.openForRespondent({ principalId: OWNER, briefId: "guest-brief" });
    const client = connect(port, granted.ticket);
    await client.opened;
    client.socket.send(START);
    await expect.poll(() => client.frames.find((frame) => frame.type === "ready")).toMatchObject({ sessionId: granted.sessionId });
    client.socket.send(JSON.stringify({ type: "text_input", text: "I met her at work" }));
    await expect.poll(() => answers).toEqual([expect.objectContaining({ ownerId: OWNER, briefId: "guest-brief", answer: "I met her at work", source: "typed" })]);
    const replay = connect(port, granted.ticket);
    await expect.poll(() => replay.state.closed).toBe(true);
    expect(replay.frames).toEqual([expect.objectContaining({ type: "error", code: "invalid_ticket" })]);
  });

  it("runs a respondent session on the grant's persona, language and length, whatever the start frame asks for", async () => {
    const recorded = recordingAdapter();
    const { port, voice } = await gateway(ENV_ON, false, { adapter: recorded.adapter });
    voice.registerBrief("guest-brief");
    const granted = voice.openForRespondent({ principalId: OWNER, briefId: "guest-brief", persona: "atlas", locale: "de", maxSessionMs: 1_000 });
    const client = connect(port, granted.ticket);
    await client.opened;
    const openedAt = Date.now();
    // The respondent's client asks for another voice and language: the interview's service already chose.
    client.socket.send(JSON.stringify({ ...JSON.parse(START), persona: "sage", locale: "fr" }));
    await expect.poll(() => client.frames.find((frame) => frame.type === "ready")).toMatchObject({ persona: "atlas", maxSessionMs: 1_000 });
    expect(recorded.connects).toEqual([expect.objectContaining({ persona: "atlas", locale: "de" })]);
    // A one-second interview ends after a second, not at the general 30 minutes.
    await expect.poll(() => client.frames.at(-1), { timeout: 5_000 }).toMatchObject({ type: "ended", reason: "max_duration" });
    expect(Date.now() - openedAt).toBeGreaterThanOrEqual(900);
    await expect.poll(() => voice.registry.size()).toBe(0);
  });

  it("leaves the choices a grant did not make to the respondent's client, and an owner's own session to the owner", async () => {
    const recorded = recordingAdapter();
    const { port, voice } = await gateway(ENV_ON, true, { adapter: recorded.adapter });
    voice.registerBrief("guest-brief");
    const started = async (ticket: string) => {
      const client = connect(port, ticket);
      await client.opened;
      client.socket.send(JSON.stringify({ ...JSON.parse(START), persona: "sage", locale: "fr" }));
      await expect.poll(() => client.frames.some((frame) => frame.type === "ready")).toBe(true);
      return { connected: recorded.connects.at(-1)!, ready: client.frames.find((frame) => frame.type === "ready")! };
    };
    const open = await started(voice.openForRespondent({ principalId: OWNER, briefId: "guest-brief" }).ticket);
    expect(open.connected).toMatchObject({ persona: "sage", locale: "fr" });
    expect(open.ready).toMatchObject({ maxSessionMs: VOICE_SESSION_LIMITS.maxSessionMs });
    const own = await started((await createSession(port)).body.ticket);
    expect(own.connected).toMatchObject({ persona: "sage", locale: "fr" });
  });

  it("bounds what a respondent grant may ask for", async () => {
    const voice = runtime();
    voice.registerBrief("guest-brief");
    const grant = (extra: Record<string, unknown>) => voice.openForRespondent({ principalId: OWNER, briefId: "guest-brief", ...extra } as never);
    // Longer than the general limit is the general limit.
    expect(voice.tickets.consume(grant({ maxSessionMs: 24 * 60 * 60_000 }).ticket, OWNER)).toMatchObject({ respondent: true, maxSessionMs: VOICE_SESSION_LIMITS.maxSessionMs });
    expect(voice.tickets.consume(grant({ maxSessionMs: 5 * 60_000, persona: "ember", locale: "fa" }).ticket, OWNER)).toMatchObject({ maxSessionMs: 5 * 60_000, persona: "ember", request: { locale: "fa" } });
    for (const bad of [{ maxSessionMs: 0 }, { maxSessionMs: -5 }, { maxSessionMs: 1.5 }, { maxSessionMs: Number.NaN }, { maxSessionMs: "60000" }, { persona: "hal" }, { persona: "" }, { locale: "de_DE" }, { locale: "../etc" }]) {
      expect(() => grant(bad), JSON.stringify(bad)).toThrow();
    }
    expect(voice.tickets.size()).toBe(0);
  });

  it("refuses a respondent ticket for another principal or a withdrawn brief, and an owner's talk ticket from a non-owner", async () => {
    const { port, voice } = await gateway(ENV_ON, false);
    const withdraw = voice.registerBrief("guest-brief");
    const refused = async (ticket: string) => {
      const client = connect(port, ticket);
      await expect.poll(() => client.state.closed).toBe(true);
      return client.frames;
    };
    const invalidTicket = [expect.objectContaining({ type: "error", code: "invalid_ticket" })];
    // Issued to someone else: an exact principal match is required, and the attempt burns the ticket.
    expect(await refused(voice.openForRespondent({ principalId: "someone-else", briefId: "guest-brief" }).ticket)).toEqual(invalidTicket);
    // A talk ticket is an owner's ticket: holding one does not make a non-owner admissible.
    const talk = voice.tickets.issue({ ownerId: OWNER, sessionId: "vs_talk", epoch: 1, request: { mode: "talk", turnMode: "hands_free", surface: "web_desktop" } });
    expect(await refused(talk)).toEqual(invalidTicket);
    // The brief's service withdrew it before the respondent connected.
    const late = voice.openForRespondent({ principalId: OWNER, briefId: "guest-brief" });
    withdraw();
    expect(await refused(late.ticket)).toEqual(invalidTicket);
    expect(voice.registry.size()).toBe(0);
  });

  it("declines an in-flight ticket when shutdown overtakes the preference read", async () => {
    const loading = Promise.withResolvers<void>();
    const preferences = Promise.withResolvers<VoicePreferences>();
    const { port, voice } = await gateway(ENV_ON, true, { preferences: {
      ...savedPreferences({}),
      load: () => { loading.resolve(); return preferences.promise; },
    } });
    const admission = createSession(port);
    await loading.promise;
    voice.shutdown();
    preferences.resolve(DEFAULT_VOICE_PREFERENCES);
    expect((await admission).status).toBe(503);
    expect(voice.tickets.size()).toBe(0);
  });

  it("connects the provider with the owner's saved Interrupt by speaking choice unless the start frame names one", async () => {
    const recorded = recordingAdapter();
    const { port } = await gateway(ENV_ON, true, { adapter: recorded.adapter, preferences: savedPreferences({ interruptBySpeaking: false }) });
    const started = async (start: Record<string, unknown>) => {
      const client = connect(port, (await createSession(port)).body.ticket);
      await client.opened;
      client.socket.send(JSON.stringify({ ...JSON.parse(START), ...start }));
      await expect.poll(() => client.frames.some((frame) => frame.type === "ready")).toBe(true);
      return recorded.connects.at(-1)!.interruptBySpeaking;
    };
    expect(await started({})).toBe(false);
    expect(await started({ interruptBySpeaking: true })).toBe(true);
  });

  it("starts talk with speech interrupts on when the saved choice cannot be read", async () => {
    const recorded = recordingAdapter();
    const { port } = await gateway(ENV_ON, true, { adapter: recorded.adapter, preferences: savedPreferences({}, true) });
    const created = await createSession(port);
    expect(created.status).toBe(201);
    const client = connect(port, created.body.ticket);
    await client.opened;
    client.socket.send(START);
    await expect.poll(() => client.frames.some((frame) => frame.type === "ready")).toBe(true);
    expect(recorded.connects.at(-1)!.interruptBySpeaking).toBe(true);
  });

  it("refuses a frame over 32 KiB from its header, before the payload is received", async () => {
    const { port, voice } = await gateway();
    const created = await createSession(port);
    const raw = await connectRaw(port, created.body.ticket);
    await expect.poll(() => voice.registry.size()).toBe(1);
    // 50 MiB declared, 16 bytes sent: a server that waits to assemble the message never answers.
    raw.socket.write(Buffer.concat([textFrameHeader(50 * 1024 * 1024), Buffer.alloc(16)]));
    await expect.poll(() => raw.closeCode()).toBe(1009);
    // The session ends with the refusal, not when the peer gets round to closing.
    await expect.poll(() => voice.registry.size()).toBe(0);
  });

  it("applies the limit to a frame sent in the same packet as the upgrade request", async () => {
    const { port, voice } = await gateway();
    const created = await createSession(port);
    const raw = await connectRaw(port, created.body.ticket, Buffer.concat([textFrameHeader(50 * 1024 * 1024), Buffer.alloc(16)]));
    await expect.poll(() => raw.closeCode()).toBe(1009);
    await expect.poll(() => voice.registry.size()).toBe(0);
  });

  it("refuses a complete message just over the limit at the socket, and still takes one just under it", async () => {
    const { port } = await gateway();
    const created = await createSession(port);
    const client = connect(port, created.body.ticket);
    await client.opened;
    const closed = once(client.socket, "close") as Promise<[number, Buffer]>;
    // Under the limit the frame reaches the host, which refuses it as a frame (text over 4,000 chars).
    client.socket.send(JSON.stringify({ type: "text_input", text: "x".repeat(VOICE_SESSION_LIMITS.maxFrameBytes - 64) }));
    await expect.poll(() => client.frames.find((frame) => frame.type === "error")).toMatchObject({ code: "invalid_frame" });
    await closed;

    const second = connect(port, (await createSession(port)).body.ticket);
    await second.opened;
    const refused = once(second.socket, "close") as Promise<[number, Buffer]>;
    second.socket.send("x".repeat(VOICE_SESSION_LIMITS.maxFrameBytes + 1));
    expect((await refused)[0]).toBe(1009);
    // Refused by the receiver: the host never saw a frame, so it answered with none.
    expect(second.frames).toEqual([]);
  });

  it("limits only the socket it is given, and reports a socket it cannot limit", () => {
    const receiver = { _maxPayload: 100 * 1024 * 1024, _extensions: { "permessage-deflate": { _maxPayload: 100 * 1024 * 1024 } } };
    expect(limitInboundMessageBytes({ _receiver: receiver }, 32 * 1024)).toBe(true);
    expect(receiver._maxPayload).toBe(32 * 1024);
    expect(receiver._extensions["permessage-deflate"]._maxPayload).toBe(32 * 1024);
    for (const unknown of [undefined, null, {}, { _receiver: null }, { _receiver: {} }, { _receiver: { _maxPayload: "big" } }]) {
      expect(limitInboundMessageBytes(unknown, 32 * 1024)).toBe(false);
    }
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
