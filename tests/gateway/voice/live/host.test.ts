import { afterEach, describe, expect, it, vi } from "vitest";
import { VOICE_SESSION_LIMITS, VoiceServerFrameSchema, type VoiceServerEvent, type VoiceServerFrame } from "@matrix-os/contracts/voice-session";
import { createVoiceSessionHost, type VoiceSocket } from "../../../../packages/gateway/src/voice/live/host.js";
import { createVoiceSessionRegistry } from "../../../../packages/gateway/src/voice/live/registry.js";
import { createMockVoiceAdapter } from "../../../../packages/gateway/src/voice/live/adapters/mock.js";
import type { VoiceAdapterEmit, VoiceMediaAdapter } from "../../../../packages/gateway/src/voice/live/adapter.js";

function socket() {
  const frames: VoiceServerFrame[] = [];
  const closes: Array<{ code?: number; reason?: string }> = [];
  let buffered = 0;
  const value: VoiceSocket & { frames: VoiceServerFrame[]; closes: typeof closes; setBuffered(n: number): void } = {
    frames, closes,
    // The consumer parses with the production schema: a frame the client would reject fails here.
    send: (text) => { frames.push(VoiceServerFrameSchema.parse(JSON.parse(text))); },
    close: (code, reason) => { closes.push({ code, reason }); },
    bufferedAmount: () => buffered,
    setBuffered: (n) => { buffered = n; },
  };
  return value;
}

function pcm(ms: number, amplitude: number): string {
  const samples = 16 * ms;
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) buffer.writeInt16LE(Math.round(Math.sin(index / 5) * amplitude), index * 2);
  return buffer.toString("base64");
}

function host(adapter: VoiceMediaAdapter = createMockVoiceAdapter({ NODE_ENV: "test" }), onEnded = vi.fn()) {
  const s = socket();
  const h = createVoiceSessionHost({ sessionId: "vs_test", epoch: 3, ownerId: "owner", socket: s, adapter, onEnded, log: () => undefined });
  const send = (frame: unknown) => h.receive(JSON.stringify(frame));
  return { s, h, send, onEnded };
}

const START = { type: "start", turnMode: "hands_free", input: { codec: "pcm_s16le", sampleRateHz: 16000 } };

afterEach(() => { vi.useRealTimers(); });

describe("voice session host", () => {
  it("connects the adapter on start and stamps every frame with the epoch and a rising seq", async () => {
    const { s, send } = host();
    send(START);
    await vi.waitFor(() => expect(s.frames.some((frame) => frame.type === "ready")).toBe(true));
    expect(s.frames.every((frame) => frame.epoch === 3)).toBe(true);
    expect(s.frames.map((frame) => frame.seq)).toEqual(s.frames.map((_, index) => index + 1));
    expect(s.frames.find((frame) => frame.type === "ready")).toMatchObject({ persona: "juniper", audioLocality: "cloud" });
  });

  it("hears an utterance, then replies with captions and audio (mock adapter)", async () => {
    vi.useFakeTimers();
    const { s, send } = host();
    send(START);
    await vi.waitFor(() => expect(s.frames.some((frame) => frame.type === "ready")).toBe(true));
    for (let index = 0; index < 25; index += 1) send({ type: "audio", seq: index, data: pcm(20, 8000) });
    for (let index = 0; index < 35; index += 1) send({ type: "audio", seq: 25 + index, data: pcm(20, 0) });
    expect(s.frames.some((frame) => frame.type === "transcript.provisional")).toBe(true);
    expect(s.frames.find((frame) => frame.type === "transcript.final")).toMatchObject({ text: "(mock) 0.5 s of speech" });
    await vi.advanceTimersByTimeAsync(400);
    const types = s.frames.map((frame) => frame.type);
    expect(types).toContain("response.segment");
    expect(types).toContain("response.audio");
    expect(s.frames.filter((frame) => frame.type === "state").map((frame) => frame.type === "state" && frame.state)).toEqual(["listening", "thinking", "speaking", "listening"]);
  });

  it("closes on an unknown frame type, a frame over 32 KiB, and binary data", async () => {
    for (const bad of [JSON.stringify({ type: "hack" }), JSON.stringify({ type: "text_input", text: "x".repeat(40_000) }), "not json"]) {
      const { s, h, onEnded } = host();
      h.receive(bad);
      expect(s.frames.find((frame) => frame.type === "error")).toMatchObject({ code: "invalid_frame" });
      expect(s.closes).toHaveLength(1);
      expect(onEnded).toHaveBeenCalledWith("vs_test", "error");
    }
    const { s, h } = host();
    h.receive(new Uint8Array([1, 2, 3]));
    expect(s.frames.find((frame) => frame.type === "error")).toMatchObject({ code: "invalid_frame" });
  });

  it("refuses audio before the adapter is ready", () => {
    const { s, send } = host();
    send({ type: "audio", seq: 0, data: pcm(20, 0) });
    expect(s.frames.find((frame) => frame.type === "error")).toMatchObject({ code: "invalid_frame" });
  });

  it("times out an adapter that never connects, with a coarse error", async () => {
    vi.useFakeTimers();
    const stuck: VoiceMediaAdapter = { id: "mock", audioLocality: "cloud", supportsSpeed: false, outputSampleRateHz: 16000, connect: ({ signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("provider-secret-detail")))) };
    const { s, send } = host(stuck);
    send(START);
    await vi.advanceTimersByTimeAsync(8_100);
    expect(s.frames.find((frame) => frame.type === "error")).toMatchObject({ code: "timeout", retryable: true });
    expect(JSON.stringify(s.frames)).not.toContain("provider-secret-detail");
  });

  it("drops reply audio while small control frames still fit the socket budget", async () => {
    vi.useFakeTimers();
    const { h, s, send } = host();
    send(START);
    await vi.waitFor(() => expect(s.frames.some((frame) => frame.type === "ready")).toBe(true));
    s.setBuffered(VOICE_SESSION_LIMITS.maxOutboundQueueBytes - 256);
    send({ type: "text_input", text: "hello" });
    await vi.advanceTimersByTimeAsync(400);
    expect(s.frames.some((frame) => frame.type === "response.audio")).toBe(false);
    expect(s.frames.filter((frame) => frame.type === "backpressure")).toHaveLength(1);
    expect(s.frames.some((frame) => frame.type === "response.segment")).toBe(true);
    s.setBuffered(0);
    await vi.advanceTimersByTimeAsync(VOICE_SESSION_LIMITS.heartbeatOfflineMs);
    expect(h.isEnded()).toBe(false);
    send({ type: "ping", t: 1 });
    expect(s.frames.at(-1)).toMatchObject({ type: "pong", t: 1 });
  });

  it("bounds even pong frames and releases an undrained session for retry", async () => {
    vi.useFakeTimers();
    const { h, s, send, onEnded } = host();
    send(START);
    await vi.waitFor(() => expect(s.frames.some((frame) => frame.type === "ready")).toBe(true));
    const sent = s.frames.length;
    s.setBuffered(VOICE_SESSION_LIMITS.maxOutboundQueueBytes - 1);
    send({ type: "ping", t: 1 });
    send({ type: "ping", t: 2 });
    expect(s.frames).toHaveLength(sent);

    await vi.advanceTimersByTimeAsync(VOICE_SESSION_LIMITS.heartbeatOfflineMs);
    expect(h.isEnded()).toBe(true);
    expect(s.frames).toHaveLength(sent);
    expect(s.closes).toEqual([{ code: 1013, reason: "error" }]);
    expect(onEnded).toHaveBeenCalledExactlyOnceWith("vs_test", "error");
  });

  it("keeps a paused session quiet and refuses 24 kHz input", async () => {
    vi.useFakeTimers();
    const { s, send } = host();
    send(START);
    await vi.waitFor(() => expect(s.frames.some((frame) => frame.type === "ready")).toBe(true));
    send({ type: "text_input", text: "hello" });
    send({ type: "pause" });
    await vi.advanceTimersByTimeAsync(400);
    expect(s.frames.some((frame) => frame.type === "response.audio")).toBe(false);
    expect(s.frames.filter((frame) => frame.type === "state").at(-1)).toMatchObject({ state: "paused" });
    const other = host();
    other.send({ ...START, input: { codec: "pcm_s16le", sampleRateHz: 24000 } });
    expect(other.s.frames.find((frame) => frame.type === "error")).toMatchObject({ code: "invalid_frame" });
  });

  it("refuses the mock adapter in production", () => {
    expect(() => createMockVoiceAdapter({ NODE_ENV: "production" })).toThrow(/test-only/);
  });
});

describe("Interrupt by speaking reaches the adapter (TK-5)", () => {
  async function connectedWith(start: Record<string, unknown>, sessionDefault?: boolean) {
    const connects: boolean[] = [];
    const adapter: VoiceMediaAdapter = {
      id: "mock", audioLocality: "cloud", supportsSpeed: false, outputSampleRateHz: 16000,
      connect: async (options) => {
        connects.push(options.interruptBySpeaking);
        return { sendAudio: vi.fn(), setCapture: vi.fn(), sendText: vi.fn(), interrupt: vi.fn(), say: vi.fn(), close: vi.fn() };
      },
    };
    const s = socket();
    const h = createVoiceSessionHost({
      sessionId: "vs_test", epoch: 1, ownerId: "owner", socket: s, adapter, onEnded: vi.fn(), log: () => undefined,
      ...(sessionDefault === undefined ? {} : { interruptBySpeaking: sessionDefault }),
    });
    h.receive(JSON.stringify({ ...START, ...start }));
    await vi.waitFor(() => expect(s.frames.some((frame) => frame.type === "ready")).toBe(true));
    return connects;
  }

  it("uses the start frame's choice, then the session's saved choice, then on", async () => {
    expect(await connectedWith({ interruptBySpeaking: false })).toEqual([false]);
    expect(await connectedWith({ interruptBySpeaking: true }, false)).toEqual([true]);
    expect(await connectedWith({}, false)).toEqual([false]);
    expect(await connectedWith({})).toEqual([true]);
  });

  it("refuses a start frame whose choice is not a boolean", () => {
    const { s, send } = host();
    send({ ...START, interruptBySpeaking: "no" });
    expect(s.frames.find((frame) => frame.type === "error")).toMatchObject({ code: "invalid_frame" });
  });
});

describe("voice session registry", () => {
  function admit(registry: ReturnType<typeof createVoiceSessionRegistry>, ownerId: string, sessionId: string, now: () => number = Date.now) {
    const s = socket();
    const result = registry.admit(() => createVoiceSessionHost({
      sessionId, epoch: 1, ownerId, socket: s, adapter: createMockVoiceAdapter({ NODE_ENV: "test" }), now,
      onEnded: (id) => registry.remove(id), log: () => undefined,
    }), ownerId);
    return { s, result };
  }

  it("supersedes the owner's previous session", () => {
    const registry = createVoiceSessionRegistry();
    const first = admit(registry, "owner", "vs_1");
    admit(registry, "owner", "vs_2");
    expect(first.s.frames.at(-1)).toMatchObject({ type: "ended", reason: "superseded" });
    expect(registry.size()).toBe(1);
    registry.shutdown();
  });

  it("refuses the ninth session on a gateway", () => {
    const registry = createVoiceSessionRegistry();
    for (let index = 0; index < 8; index += 1) expect(typeof admit(registry, `o${index}`, `vs_${index}`).result).toBe("object");
    expect(admit(registry, "o9", "vs_9").result).toBe("session_limit_reached");
    registry.shutdown();
  });

  it("sweeps sessions idle for 90 s and drains on shutdown", () => {
    let at = 0;
    const registry = createVoiceSessionRegistry({ now: () => at });
    const idle = admit(registry, "a", "vs_a", () => at);
    at = 91_000;
    registry.sweep();
    expect(idle.s.frames.at(-1)).toMatchObject({ type: "ended", reason: "idle" });
    const live = admit(registry, "b", "vs_b", () => at);
    registry.shutdown();
    expect(live.s.frames.at(-1)).toMatchObject({ type: "ended", reason: "server_shutdown" });
    expect(registry.size()).toBe(0);
    expect(admit(registry, "c", "vs_c").result).toBe("closing");
  });

  /** A session that reached `ready` on a clock the test moves; pings never count as activity. */
  async function readySession(registry: ReturnType<typeof createVoiceSessionRegistry>, now: () => number) {
    const { s, result } = admit(registry, "owner", "vs_p", now);
    if (typeof result === "string") throw new Error(result);
    const send = (frame: unknown) => result.receive(JSON.stringify(frame));
    send(START);
    await vi.waitFor(() => expect(s.frames.some((frame) => frame.type === "ready")).toBe(true));
    const ended = () => s.frames.filter((frame) => frame.type === "ended").map((frame) => frame.type === "ended" && frame.reason);
    return { s, send, ended };
  }

  it("keeps a paused session for the 10-minute resume window, then ends it as paused_expired", async () => {
    let at = 0;
    const registry = createVoiceSessionRegistry({ now: () => at });
    const { send, ended } = await readySession(registry, () => at);
    send({ type: "pause" });
    // Paused: no microphone frames arrive, and the heartbeat is not activity.
    for (at = 30_000; at < 10 * 60_000; at += 30_000) {
      send({ type: "ping", t: at });
      registry.sweep();
    }
    expect(ended()).toEqual([]);
    expect(registry.size()).toBe(1);
    at = 10 * 60_000;
    registry.sweep();
    expect(ended()).toEqual(["paused_expired"]);
    expect(registry.size()).toBe(0);
    registry.shutdown();
  });

  it("counts the resume window from the first pause and returns to the 90 s idle deadline on resume", async () => {
    let at = 0;
    const registry = createVoiceSessionRegistry({ now: () => at });
    const { send, ended } = await readySession(registry, () => at);
    send({ type: "pause" });
    at = 5 * 60_000;
    // A repeated pause does not start a new window.
    send({ type: "pause" });
    send({ type: "resume" });
    at += 89_000;
    registry.sweep();
    expect(ended()).toEqual([]);
    at += 1_000;
    registry.sweep();
    expect(ended()).toEqual(["idle"]);
    registry.shutdown();

    at = 0;
    const second = createVoiceSessionRegistry({ now: () => at });
    const again = await readySession(second, () => at);
    again.send({ type: "pause" });
    at = 5 * 60_000;
    again.send({ type: "pause" });
    at = 10 * 60_000;
    second.sweep();
    expect(again.ended()).toEqual(["paused_expired"]);
    second.shutdown();
  });

  it("ends a session at its own shorter length, and never lets one run past the general limit", () => {
    let at = 0;
    // No idle deadline here, so only the length can end a session.
    const registry = createVoiceSessionRegistry({ now: () => at, idleMs: Number.MAX_SAFE_INTEGER });
    const hostWith = (sessionId: string, maxSessionMs: number) => {
      const s = socket();
      const admitted = registry.admit(() => createVoiceSessionHost({
        sessionId, epoch: 1, ownerId: sessionId, socket: s, adapter: createMockVoiceAdapter({ NODE_ENV: "test" }), now: () => at, maxSessionMs,
        onEnded: (id) => registry.remove(id), log: () => undefined,
      }), sessionId);
      if (typeof admitted === "string") throw new Error(admitted);
      return { s, admitted };
    };
    const short = hostWith("vs_short", 2 * 60_000);
    const greedy = hostWith("vs_greedy", 24 * 60 * 60_000);
    expect(greedy.admitted.maxSessionMs).toBe(30 * 60_000);
    at = 2 * 60_000 - 1;
    registry.sweep();
    expect(short.s.frames).toEqual([]);
    at = 2 * 60_000;
    registry.sweep();
    expect(short.s.frames.at(-1)).toMatchObject({ type: "ended", reason: "max_duration" });
    expect(greedy.s.frames).toEqual([]);
    at = 30 * 60_000;
    registry.sweep();
    expect(greedy.s.frames.at(-1)).toMatchObject({ type: "ended", reason: "max_duration" });
    registry.shutdown();
  });

  it("still ends a paused session at the overall session length", async () => {
    let at = 0;
    const registry = createVoiceSessionRegistry({ now: () => at });
    const { send, ended } = await readySession(registry, () => at);
    at = 25 * 60_000;
    send({ type: "pause" });
    at = 30 * 60_000;
    registry.sweep();
    expect(ended()).toEqual(["max_duration"]);
    registry.shutdown();
  });
});

describe("the idle deadline counts voice activity, not frames", () => {
  /** A ready hands-free session on a clock the test moves, with an adapter that says only what the test tells it to. */
  async function session() {
    const clock = { at: 0 };
    let emit: VoiceAdapterEmit = () => undefined;
    const adapter: VoiceMediaAdapter = {
      id: "mock", audioLocality: "cloud", supportsSpeed: false, outputSampleRateHz: 16000,
      connect: async (options) => {
        emit = options.emit;
        return { sendAudio: vi.fn(), setCapture: vi.fn(), sendText: vi.fn(), interrupt: vi.fn(), say: vi.fn(), close: vi.fn() };
      },
    };
    const registry = createVoiceSessionRegistry({ now: () => clock.at });
    const s = socket();
    const admitted = registry.admit(() => createVoiceSessionHost({
      sessionId: "vs_idle", epoch: 1, ownerId: "owner", socket: s, adapter, now: () => clock.at, onEnded: (id) => registry.remove(id), log: () => undefined,
    }), "owner");
    if (typeof admitted === "string") throw new Error(admitted);
    const send = (frame: unknown) => admitted.receive(JSON.stringify(frame));
    send(START);
    await vi.waitFor(() => expect(s.frames.some((frame) => frame.type === "ready")).toBe(true));
    let seq = 0;
    /** One second of the open microphone: a frame of `amplitude` and a heartbeat, then a sweep. */
    const second = (amplitude: number) => {
      clock.at += 1_000;
      send({ type: "audio", seq: seq += 1, data: pcm(20, amplitude) });
      send({ type: "ping", t: clock.at });
      registry.sweep();
    };
    const ended = () => s.frames.filter((frame) => frame.type === "ended").map((frame) => frame.type === "ended" && frame.reason);
    return { clock, registry, send, second, ended, provider: (event: VoiceServerEvent) => emit(event) };
  }

  it("ends a hands-free session whose owner walked away, though the open mic keeps sending silence", async () => {
    const { clock, registry, second, ended } = await session();
    for (let index = 0; index < 89; index += 1) second(0);
    expect(ended()).toEqual([]);
    second(0);
    expect(clock.at).toBe(90_000);
    expect(ended()).toEqual(["idle"]);
    registry.shutdown();
  });

  it("does not count room noise under the voice threshold", async () => {
    const { registry, second, ended } = await session();
    for (let index = 0; index < 90; index += 1) second(300);
    expect(ended()).toEqual(["idle"]);
    registry.shutdown();
  });

  it("restarts the deadline on speech, on typed input and on a provider turn", async () => {
    const { clock, registry, send, second, ended, provider } = await session();
    for (let index = 0; index < 60; index += 1) second(0);
    second(8_000);
    for (let index = 0; index < 89; index += 1) second(0);
    expect(ended()).toEqual([]);
    send({ type: "text_input", text: "still here" });
    for (let index = 0; index < 89; index += 1) second(0);
    expect(ended()).toEqual([]);
    // The provider heard the owner, even if the frames were too quiet for the gateway's own threshold.
    provider({ type: "transcript.provisional", turnId: "vturn_1", text: "hello" });
    for (let index = 0; index < 89; index += 1) second(0);
    expect(ended()).toEqual([]);
    second(0);
    expect(clock.at).toBe((61 + 89 + 89 + 90) * 1_000);
    expect(ended()).toEqual(["idle"]);
    registry.shutdown();
  });

  it("counts from the end of a reply the owner is still hearing, and from an interruption that cut it", async () => {
    const long = await session();
    // Two minutes of reply audio, generated at once: it is still playing long after the last frame was sent.
    for (let index = 0; index < 200; index += 1) long.provider({ type: "response.audio", responseId: "vresp_1", data: pcm(600, 4_000) });
    for (let index = 0; index < 120 + 89; index += 1) long.second(0);
    expect(long.ended()).toEqual([]);
    long.second(0);
    expect(long.ended()).toEqual(["idle"]);
    long.registry.shutdown();

    // A tap or shortcut interrupt, a provider interruption, and Pause then Resume each stop the playback.
    const cuts: Array<(cut: Awaited<ReturnType<typeof session>>) => void> = [
      (cut) => cut.send({ type: "interrupt", responseId: "vresp_1", playedThroughMs: 10_000 }),
      (cut) => cut.provider({ type: "interrupted", responseId: "vresp_1" }),
      (cut) => { cut.send({ type: "pause" }); cut.send({ type: "resume" }); },
    ];
    for (const stop of cuts) {
      const cut = await session();
      for (let index = 0; index < 200; index += 1) cut.provider({ type: "response.audio", responseId: "vresp_1", data: pcm(600, 4_000) });
      for (let index = 0; index < 10; index += 1) cut.second(0);
      stop(cut);
      for (let index = 0; index < 89; index += 1) cut.second(0);
      expect(cut.ended()).toEqual([]);
      cut.second(0);
      expect(cut.ended()).toEqual(["idle"]);
      cut.registry.shutdown();
    }
  });
});

describe("mock adapter utterance cap", () => {
  it("replies to 12 s of speech without a pause", async () => {
    vi.useFakeTimers();
    const { s, send } = host();
    send(START);
    await vi.waitFor(() => expect(s.frames.some((frame) => frame.type === "ready")).toBe(true));
    // Real-time pacing: the inbound gate refuses audio faster than a person can speak.
    for (let index = 0; index < 600; index += 1) { send({ type: "audio", seq: index, data: pcm(20, 8000) }); vi.advanceTimersByTime(20); }
    expect(s.frames.filter((frame) => frame.type === "error")).toEqual([]);
    expect(s.frames.find((frame) => frame.type === "transcript.final")).toMatchObject({ text: "(mock) 12.0 s of speech" });
  });
});
