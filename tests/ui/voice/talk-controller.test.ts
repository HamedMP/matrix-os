import { afterEach, describe, expect, it, vi } from "vitest";
import { createTalkController, VoiceTransportError, type TalkAudio, type VoiceSocketLike, type VoiceTransport } from "../../../packages/ui/src/voice/talk-controller";
import { createTalkStore } from "../../../packages/ui/src/voice/talk-store";

class FakeSocket implements VoiceSocketLike {
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: VoiceSocketLike["onopen"] = null;
  onmessage: VoiceSocketLike["onmessage"] = null;
  onclose: VoiceSocketLike["onclose"] = null;
  onerror: VoiceSocketLike["onerror"] = null;
  closed = false;
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.closed = true; this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.({}); }
  receive(frame: object) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

function setup(options: { micError?: Error; createError?: Error; defaults?: () => { turnMode: "hands_free" | "push_to_talk"; persona: "juniper" | "sage" | "ember" | "atlas"; interruptBySpeaking: boolean; locale?: string; deviceId?: string } } = {}) {
  const socket = new FakeSocket();
  const transport: VoiceTransport = {
    capabilities: vi.fn(),
    createSession: vi.fn(async () => {
      if (options.createError) throw options.createError;
      return { sessionId: "vs_one", ticket: "t".repeat(43), wsPath: "/ws/voice/session" as const, epoch: 4, limits: { maxSessionMs: 1, idleTimeoutMs: 1, maxFrameBytes: 1, preRollMs: 3000 } };
    }),
    openSocket: vi.fn(() => socket),
    endSession: vi.fn(async () => undefined),
  };
  let chunk: ((pcm: Uint8Array) => void) | null = null;
  let level: ((value: number) => void) | null = null;
  const mic = { isLive: () => true, stop: vi.fn(async () => undefined) };
  const playing = { value: false };
  const playback = { enqueue: vi.fn(() => { playing.value = true; }), playedMs: () => 180, isPlaying: () => playing.value, flush: vi.fn(() => { playing.value = false; }), close: vi.fn(async () => undefined) };
  const audio: TalkAudio = {
    startMic: vi.fn(async (handlers) => {
      if (options.micError) throw options.micError;
      chunk = handlers.onChunk; level = handlers.onLevel;
      return mic;
    }),
    createPlayback: vi.fn(() => playback),
  };
  const store = createTalkStore();
  const controller = createTalkController({ transport, audio, store, surface: "web_desktop", ...(options.defaults ? { defaults: options.defaults } : {}) });
  return { socket, transport, audio, store, controller, mic, playback, say: (pcm: Uint8Array, value = 0.3) => { level?.(value); chunk?.(pcm); } };
}

afterEach(() => { vi.useRealTimers(); });

describe("talk controller", () => {
  it("paints connecting before any await", () => {
    const { controller, store } = setup();
    void controller.start("hands_free");
    expect(store.getState().phase).toBe("connecting");
  });

  it("sends audio captured before ready once, in order, after ready", async () => {
    const { controller, store, socket, say } = setup();
    await controller.start("hands_free");
    say(new Uint8Array([1, 1]));
    say(new Uint8Array([2, 2]));
    expect(store.getState().bufferingBeforeReady).toBe(true);
    socket.open();
    expect(socket.sent[0]).toMatchObject({ type: "start", turnMode: "hands_free", input: { sampleRateHz: 16000 } });
    say(new Uint8Array([3, 3]));
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    say(new Uint8Array([4, 4]));
    const audio = socket.sent.filter((frame) => frame.type === "audio");
    // The pre-roll goes as one coalesced frame (bytes in order), then live audio frame by frame.
    const bytes = (frame: Record<string, unknown>) => Array.from(atob(frame.data as string), (char) => char.charCodeAt(0));
    expect(audio.map(bytes)).toEqual([[1, 1, 2, 2, 3, 3], [4, 4]]);
    expect(audio.map((frame) => frame.seq)).toEqual([1, 2]);
    expect(store.getState()).toMatchObject({ phase: "listening", bufferingBeforeReady: false });
  });

  it("sends a full pre-roll in a few frames, so the gateway's frame rate limit is never hit", async () => {
    const { controller, socket, say } = setup();
    await controller.start("hands_free");
    for (let index = 0; index < 75; index += 1) say(new Uint8Array(1_280).fill(index % 250));
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    const audio = socket.sent.filter((frame) => frame.type === "audio");
    expect(audio.length).toBeLessThanOrEqual(6);
    for (const frame of audio) expect(atob(frame.data as string).length).toBeLessThanOrEqual(19_200);
    expect(audio.reduce((total, frame) => total + atob(frame.data as string).length, 0)).toBe(75 * 1_280);
  });

  it("stops playback locally on barge-in, then sends interrupt", async () => {
    const { controller, store, socket, say, playback } = setup();
    await controller.start("hands_free");
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    socket.receive({ type: "response.segment", epoch: 4, seq: 2, responseId: "vresp_r1", text: "Here is your week", final: false });
    socket.receive({ type: "response.audio", epoch: 4, seq: 3, responseId: "vresp_r1", data: btoa("\u0000\u0001\u0000\u0001") });
    expect(playback.enqueue).toHaveBeenCalledTimes(1);
    const frame = new Uint8Array(1280); // 40 ms
    say(frame); say(frame);
    expect(playback.flush).not.toHaveBeenCalled();
    say(frame);
    expect(playback.flush).toHaveBeenCalledTimes(1);
    expect(socket.sent.find((sent) => sent.type === "interrupt")).toEqual({ type: "interrupt", responseId: "vresp_r1", playedThroughMs: 180 });
    expect(store.getState().responseId).toBeNull();
  });

  it("ignores reply audio from an older epoch", async () => {
    const { controller, socket, playback } = setup();
    await controller.start("hands_free");
    socket.open();
    socket.receive({ type: "response.audio", epoch: 3, seq: 9, responseId: "vresp_old", data: btoa("\u0000\u0001") });
    expect(playback.enqueue).not.toHaveBeenCalled();
  });

  it("falls back with a designed state when the microphone is denied, and nothing is opened", async () => {
    const { controller, store, transport } = setup({ micError: Object.assign(new Error("denied"), { name: "NotAllowedError" }) });
    await controller.start("hands_free");
    expect(store.getState()).toMatchObject({ phase: "error", error: { code: "microphone_denied" } });
    expect(transport.createSession).not.toHaveBeenCalled();
  });

  it("says why when talk is unavailable or the gateway is older", async () => {
    const { controller, store, mic } = setup({ createError: new VoiceTransportError("update_required") });
    await controller.start("push_to_talk");
    expect(store.getState().error?.message).toBe("Update your computer to use talk.");
    expect(mic.stop).toHaveBeenCalled();
  });

  it("releases the mic and playback and ends the session on stop", async () => {
    const { controller, store, socket, mic, playback, transport } = setup();
    await controller.start("hands_free");
    socket.open();
    await controller.stop();
    expect(socket.sent.at(-1)).toEqual({ type: "end", reason: "user" });
    expect(mic.stop).toHaveBeenCalled();
    expect(playback.close).toHaveBeenCalled();
    expect(socket.closed).toBe(true);
    expect(store.getState().open).toBe(false);
    expect(transport.endSession).toHaveBeenCalledWith("vs_one");
  });

  it("starts with the saved mode and voice, and never barges in when interrupt-by-speaking is off", async () => {
    const { controller, store, socket, say, playback } = setup({ defaults: () => ({ turnMode: "push_to_talk", persona: "ember", interruptBySpeaking: false }) });
    await controller.start();
    expect(store.getState()).toMatchObject({ turnMode: "push_to_talk", persona: "ember" });
    socket.open();
    expect(socket.sent[0]).toMatchObject({ type: "start", turnMode: "push_to_talk", persona: "ember" });
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "ember", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    socket.receive({ type: "response.audio", epoch: 4, seq: 2, responseId: "vresp_r1", data: btoa("\u0000\u0001") });
    const frame = new Uint8Array(1280);
    for (let index = 0; index < 6; index += 1) say(frame);
    expect(playback.flush).not.toHaveBeenCalled();
    controller.interrupt();
    expect(playback.flush).toHaveBeenCalledTimes(1);
    expect(socket.sent.find((sent) => sent.type === "interrupt")).toMatchObject({ responseId: "vresp_r1" });
  });
});

describe("pause (HR-5)", () => {
  it("releases the mic at once and reopens it on resume, in the same session", async () => {
    const { controller, socket, mic, audio, transport } = setup();
    await controller.start("hands_free");
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    await controller.pause();
    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(socket.sent.at(-1)).toEqual({ type: "pause" });
    await controller.resume();
    expect(audio.startMic).toHaveBeenCalledTimes(2);
    expect(socket.sent.at(-1)).toEqual({ type: "resume" });
    expect(transport.createSession).toHaveBeenCalledTimes(1);
  });
});

describe("owner interview (WS-7 Her onboarding)", () => {
  it("opens an interview session on the brief, through the same transport", async () => {
    const { controller, transport } = setup();
    await controller.start(undefined, undefined, { interview: { briefId: "her-life" } });
    expect(transport.createSession).toHaveBeenCalledWith({ mode: "interview", turnMode: "hands_free", surface: "web_desktop", briefId: "her-life" }, expect.anything());
  });
});

describe("push-to-talk (TK-1)", () => {
  const READY = { type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 };

  it("holds to talk and releases to send; a held key before ready opens the turn at ready", async () => {
    const { controller, socket } = setup({ defaults: () => ({ turnMode: "push_to_talk", persona: "juniper", interruptBySpeaking: true }) });
    await controller.press();
    socket.open();
    expect(socket.sent.some((frame) => frame.type === "capture")).toBe(false);
    socket.receive(READY);
    expect(socket.sent.filter((frame) => frame.type === "capture")).toEqual([{ type: "capture", state: "started" }]);
    controller.release();
    expect(socket.sent.at(-1)).toEqual({ type: "capture", state: "stopped" });
    await controller.press();
    expect(socket.sent.at(-1)).toEqual({ type: "capture", state: "started" });
    controller.release();
    expect(socket.sent.at(-1)).toEqual({ type: "capture", state: "stopped" });
  });

  it("taps hands-free talk on and off", async () => {
    const { controller, store, socket } = setup();
    await controller.press();
    socket.open();
    controller.release();
    expect(store.getState().open).toBe(true);
    expect(socket.sent.some((frame) => frame.type === "capture")).toBe(false);
    await controller.press();
    expect(store.getState().open).toBe(false);
  });
});

describe("voice product events", () => {
  it("tracks start, barge-in and end with no ids, audio or words", async () => {
    const track = vi.fn();
    const socket = new FakeSocket();
    let chunk: ((pcm: Uint8Array) => void) | null = null;
    let level: ((value: number) => void) | null = null;
    const playing = { value: false };
    const controller = createTalkController({
      store: createTalkStore(), surface: "electron_desktop", track,
      transport: { capabilities: vi.fn(), createSession: vi.fn(async () => ({ sessionId: "vs_one", ticket: "t".repeat(43), wsPath: "/ws/voice/session" as const, epoch: 4, limits: { maxSessionMs: 1, idleTimeoutMs: 1, maxFrameBytes: 1, preRollMs: 3000 } })), openSocket: () => socket, endSession: vi.fn(async () => undefined) },
      audio: {
        startMic: vi.fn(async (handlers) => { chunk = handlers.onChunk; level = handlers.onLevel; return { isLive: () => true, stop: vi.fn(async () => undefined) }; }),
        createPlayback: () => ({ enqueue: () => { playing.value = true; }, playedMs: () => 10, isPlaying: () => playing.value, flush: () => { playing.value = false; }, close: vi.fn(async () => undefined) }),
      },
    });
    await controller.start("hands_free");
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    socket.receive({ type: "response.audio", epoch: 4, seq: 2, responseId: "vresp_r", data: btoa("\u0000\u0001") });
    for (let index = 0; index < 3; index += 1) { level!(0.3); chunk!(new Uint8Array(1280)); }
    await controller.stop();
    expect(track.mock.calls.map(([event]) => event)).toEqual(["voice_session_started", "voice_barge_in", "voice_session_ended"]);
    expect(track.mock.calls[0]![1]).toEqual({ surface: "electron_desktop", mode: "hands_free", interview: false });
    expect(track.mock.calls[2]![1]).toEqual({ reason: "user", duration_bucket: "under_30s" });
    expect(JSON.stringify(track.mock.calls)).not.toMatch(/vs_one|vresp_r/);
  });
});

describe("talk liveness (TK-9)", () => {
  it("says Still working after 15 s of thinking and fails with Retry at 45 s", async () => {
    vi.useFakeTimers();
    const { controller, store, socket } = setup();
    await controller.start("hands_free");
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    socket.receive({ type: "state", epoch: 4, seq: 2, state: "thinking" });
    // Like the gateway, answer every ping so the heartbeat stays healthy.
    let seq = 2;
    const send = socket.send.bind(socket);
    socket.send = (data: string) => { send(data); const frame = JSON.parse(data); if (frame.type === "ping") { seq += 1; socket.receive({ type: "pong", epoch: 4, seq, t: frame.t }); } };
    await vi.advanceTimersByTimeAsync(15_100);
    expect(store.getState().slow).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.getState()).toMatchObject({ phase: "error", error: { code: "timeout", retryable: true } });
  });

  it("a disposed controller never times out a later session on the shared store", async () => {
    vi.useFakeTimers();
    const { controller, store } = setup();
    controller.dispose();
    store.dispatch({ type: "open", turnMode: "hands_free", persona: "juniper" });
    store.dispatch({ type: "session", sessionId: "vs_new", epoch: 9 });
    store.dispatch({ type: "frame", frame: { type: "state", epoch: 9, seq: 1, state: "thinking" } });
    expect(store.getState().phase).toBe("thinking");
    await vi.advanceTimersByTimeAsync(46_000);
    expect(store.getState().phase).toBe("thinking");
  });

  it("keeps the newest microphone when an older start finishes opening last", async () => {
    const { controller, audio } = setup();
    const first = { isLive: () => true, stop: vi.fn(async () => undefined) };
    const second = { isLive: () => true, stop: vi.fn(async () => undefined) };
    let releaseFirst: (value: typeof first) => void = () => undefined;
    vi.mocked(audio.startMic)
      .mockImplementationOnce(() => new Promise((resolve) => { releaseFirst = resolve; }))
      .mockImplementationOnce(async () => second);
    const older = controller.start("hands_free");
    // The older start is opening its microphone when Stop and the newer start arrive.
    await vi.waitFor(() => expect(audio.startMic).toHaveBeenCalledTimes(1));
    await controller.stop();
    await controller.start("hands_free");
    releaseFirst(first);
    await older;
    expect(first.stop).toHaveBeenCalled();
    await controller.stop();
    expect(second.stop).toHaveBeenCalled();
  });

  it("a hold reuses the open push-to-talk session instead of starting another", async () => {
    const { controller, socket, transport } = setup();
    await controller.hold();
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    controller.release();
    await controller.hold();
    controller.release();
    expect(transport.createSession).toHaveBeenCalledTimes(1);
    expect(transport.createSession).toHaveBeenCalledWith(expect.objectContaining({ turnMode: "push_to_talk" }), expect.anything());
    expect(socket.sent.filter((frame) => frame.type === "capture").map((frame) => frame.state)).toEqual(["started", "stopped", "started", "stopped"]);
  });

  it("opens one microphone however many times Resume is pressed", async () => {
    const { controller, socket, audio, mic } = setup();
    await controller.start("hands_free");
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    await controller.pause();
    vi.mocked(audio.startMic).mockClear();
    await Promise.all([controller.resume(), controller.resume()]);
    expect(audio.startMic).toHaveBeenCalledTimes(1);
    await controller.stop();
    expect(mic.stop).toHaveBeenCalled();
  });

  it("an old Stop does not close a talk that started after it", async () => {
    const { controller, store, mic } = setup();
    await controller.start("hands_free");
    let finishStop: () => void = () => undefined;
    mic.stop.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finishStop = () => resolve(undefined); }));
    const stopping = controller.stop();
    const starting = controller.start("hands_free");
    finishStop();
    await stopping; await starting;
    expect(store.getState().open).toBe(true);
  });

  it("drops reply audio that arrives after Pause", async () => {
    const { controller, socket, playback } = setup();
    await controller.start("hands_free");
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    await controller.pause();
    socket.receive({ type: "response.audio", epoch: 4, seq: 2, responseId: "vresp_1", data: "AAAA" });
    expect(playback.enqueue).not.toHaveBeenCalled();
  });

  it("tells the session whether speaking over a reply interrupts it", async () => {
    const { controller, socket } = setup({ defaults: () => ({ turnMode: "hands_free", persona: "juniper", interruptBySpeaking: false }) });
    await controller.start();
    socket.open();
    expect(socket.sent[0]).toMatchObject({ type: "start", interruptBySpeaking: false });
  });

  it("sends the saved speech language as the start frame's locale", async () => {
    const { controller, socket } = setup({ defaults: () => ({ turnMode: "hands_free", persona: "juniper", interruptBySpeaking: true, locale: "de" }) });
    await controller.start();
    socket.open();
    expect(socket.sent[0]).toMatchObject({ type: "start", locale: "de" });
  });

  it("records from the microphone chosen in Settings", async () => {
    const { controller, audio } = setup({ defaults: () => ({ turnMode: "hands_free", persona: "juniper", interruptBySpeaking: true, deviceId: "mic-usb" }) });
    await controller.start();
    expect(audio.startMic).toHaveBeenCalledWith(expect.objectContaining({ deviceId: "mic-usb" }));
  });

  it("a start that Stop cancelled during cleanup never opens a microphone", async () => {
    const { controller, audio, mic } = setup();
    await controller.start("hands_free");
    let finishTeardown: () => void = () => undefined;
    mic.stop.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finishTeardown = () => resolve(undefined); }));
    vi.mocked(audio.startMic).mockClear();
    const restarting = controller.start("hands_free");
    const stopping = controller.stop();
    finishTeardown();
    await restarting; await stopping;
    expect(audio.startMic).not.toHaveBeenCalled();
  });

  it("a late dispose from a replaced host never stops watching the newer session", async () => {
    vi.useFakeTimers();
    const { controller, store, socket } = setup();
    await controller.start("hands_free");
    const stopping = controller.stop();
    await controller.start("hands_free");
    await stopping;
    controller.dispose();
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    socket.receive({ type: "state", epoch: 4, seq: 2, state: "thinking" });
    let seq = 2;
    const send = socket.send.bind(socket);
    socket.send = (data: string) => { send(data); const frame = JSON.parse(data); if (frame.type === "ping") { seq += 1; socket.receive({ type: "pong", epoch: 4, seq, t: frame.t }); } };
    await vi.advanceTimersByTimeAsync(15_100);
    expect(store.getState().slow).toBe(true);
  });

  it("an old host's controller never times out or closes a newer host's session", async () => {
    vi.useFakeTimers();
    const shared = setup();
    const store = shared.store;
    const oldHost = shared.controller;
    await oldHost.start("hands_free");
    // A layout swap: a new host (new controller, same shared store) starts while the old one stops.
    const newHost = createTalkController({ transport: shared.transport, audio: shared.audio, store, surface: "web_mobile" });
    const stopping = oldHost.stop();
    await newHost.start("hands_free");
    await stopping;
    oldHost.dispose();
    expect(store.getState().open).toBe(true);
    store.dispatch({ type: "session", sessionId: "vs_new", epoch: 9 });
    store.dispatch({ type: "frame", frame: { type: "state", epoch: 9, seq: 1, state: "thinking" } });
    await vi.advanceTimersByTimeAsync(46_000);
    // Only the owner's liveness timer may fail it; the new host's own 45 s timer does, the old one must not have earlier.
    expect(store.getState().open).toBe(true);
  });

  it("reads the current surface for each session, so one host serves a layout switch", async () => {
    const shared = setup();
    let surface: "web_desktop" | "web_mobile" = "web_desktop";
    const controller = createTalkController({ transport: shared.transport, audio: shared.audio, store: shared.store, surface: () => surface });
    await controller.start("hands_free");
    await controller.stop();
    surface = "web_mobile";
    await controller.start("hands_free");
    expect(vi.mocked(shared.transport.createSession).mock.calls.map(([body]) => body.surface)).toEqual(["web_desktop", "web_mobile"]);
  });

  it("never uploads speech buffered while connecting once the owner paused", async () => {
    const { controller, socket, say } = setup();
    await controller.start("hands_free");
    say(new Uint8Array([1, 1]));
    await controller.pause();
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    expect(socket.sent.filter((frame) => frame.type === "audio")).toEqual([]);
    expect(socket.sent.some((frame) => frame.type === "pause")).toBe(true);
  });

  it("keeps a second push-to-talk hold before ready from merging into the first turn", async () => {
    const { controller, socket, say } = setup();
    await controller.start("push_to_talk");
    controller.capture("started");
    say(new Uint8Array([1, 1]));
    controller.capture("stopped");
    controller.capture("started");
    say(new Uint8Array([2, 2]));
    controller.capture("stopped");
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    const turn = socket.sent.filter((frame) => frame.type === "capture" || frame.type === "audio");
    expect(turn.map((frame) => frame.type === "audio" ? atob(frame.data as string).charCodeAt(0) : frame.state)).toEqual(["started", 1, "stopped"]);
  });

  it("closes reply playback on Pause and opens it again on Resume", async () => {
    const { controller, socket, audio, playback } = setup();
    await controller.start("hands_free");
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    await controller.pause();
    expect(playback.close).toHaveBeenCalled();
    vi.mocked(audio.createPlayback).mockClear();
    await controller.resume();
    expect(audio.createPlayback).toHaveBeenCalledTimes(1);
  });

  it("a start that Stop cancelled while a paused mic was closing never opens playback", async () => {
    const { controller, audio, mic } = setup();
    let grantMic: () => void = () => undefined;
    vi.mocked(audio.startMic).mockImplementationOnce(() => new Promise((resolve) => { grantMic = () => resolve(mic); }));
    let finishMicStop: () => void = () => undefined;
    mic.stop.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finishMicStop = () => resolve(undefined); }));
    const starting = controller.start("hands_free");
    await vi.waitFor(() => expect(audio.startMic).toHaveBeenCalled());
    // Paused while the permission prompt is open: the granted mic is closed at once.
    void controller.pause();
    grantMic();
    await vi.waitFor(() => expect(mic.stop).toHaveBeenCalled());
    // Stop arrives while that mic is still closing.
    const stopping = controller.stop();
    finishMicStop();
    await starting; await stopping;
    expect(audio.createPlayback).not.toHaveBeenCalled();
  });

  it("gives the whole connect one deadline from the gesture, a slow permission prompt included", async () => {
    vi.useFakeTimers();
    const { controller, store, audio, mic } = setup();
    let grantMic: () => void = () => undefined;
    vi.mocked(audio.startMic).mockImplementationOnce(() => new Promise((resolve) => { grantMic = () => resolve(mic); }));
    void controller.start("hands_free");
    await vi.advanceTimersByTimeAsync(8_100);
    expect(store.getState()).toMatchObject({ phase: "error", error: { code: "timeout" } });
    // A mic granted after the deadline is released at once, never left live.
    grantMic();
    await vi.advanceTimersByTimeAsync(10);
    expect(mic.stop).toHaveBeenCalled();
  });

  it("does not restart the deadline after the ticket: socket time counts against the same 8 s", async () => {
    vi.useFakeTimers();
    const { controller, store, transport } = setup();
    vi.mocked(transport.createSession).mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      return { sessionId: "vs_one", ticket: "t".repeat(43), wsPath: "/ws/voice/session" as const, epoch: 4, limits: { maxSessionMs: 1, idleTimeoutMs: 1, maxFrameBytes: 1, preRollMs: 3000 } };
    });
    void controller.start("hands_free");
    await vi.advanceTimersByTimeAsync(6_100);
    expect(store.getState().phase).toBe("connecting");
    await vi.advanceTimersByTimeAsync(2_100);
    expect(store.getState()).toMatchObject({ phase: "error", error: { code: "timeout" } });
  });

  it("stops sending speech into a half-open connection and ends it when the heartbeat is lost", async () => {
    vi.useFakeTimers();
    const { controller, store, socket, say, mic } = setup();
    await controller.start("hands_free");
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    // The socket still reports OPEN, but pongs stop arriving.
    await vi.advanceTimersByTimeAsync(4_000);
    expect(store.getState().phase).toBe("reconnecting");
    const before = socket.sent.filter((frame) => frame.type === "audio").length;
    say(new Uint8Array([9, 9]));
    expect(socket.sent.filter((frame) => frame.type === "audio").length).toBe(before);
    await vi.advanceTimersByTimeAsync(2_100);
    expect(store.getState()).toMatchObject({ phase: "error", error: { code: "offline", retryable: true } });
    expect(socket.closed).toBe(true);
    expect(mic.stop).toHaveBeenCalled();
  });

  it("never queues audio past the send-buffer cap", async () => {
    const { controller, socket, say } = setup();
    await controller.start("hands_free");
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    Object.assign(socket, { bufferedAmount: 10_000_000 });
    say(new Uint8Array([7, 7]));
    expect(socket.sent.filter((frame) => frame.type === "audio")).toEqual([]);
  });

  it("interrupts a playing reply on an explicit press instead of ending hands-free talk", async () => {
    const { controller, store, socket } = setup();
    await controller.start("hands_free");
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    socket.receive({ type: "response.audio", epoch: 4, seq: 2, responseId: "vresp_1", data: "AAAA" });
    socket.receive({ type: "state", epoch: 4, seq: 3, state: "speaking" });
    await controller.press();
    expect(socket.sent.some((frame) => frame.type === "interrupt")).toBe(true);
    expect(store.getState().open).toBe(true);
  });

  it("needs a fresh press after Pause: a hold never survives into Resume", async () => {
    const { controller, socket, say } = setup();
    await controller.start("push_to_talk");
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    controller.capture("started");
    await controller.pause();
    await controller.resume();
    const before = socket.sent.filter((frame) => frame.type === "audio").length;
    say(new Uint8Array([5, 5]));
    expect(socket.sent.filter((frame) => frame.type === "audio").length).toBe(before);
  });

  it("releases the mic at once when reply playback cannot be set up", async () => {
    const { controller, store, audio, mic } = setup();
    vi.mocked(audio.createPlayback).mockImplementationOnce(() => { throw new Error("no audio output"); });
    await controller.start("hands_free");
    expect(mic.stop).toHaveBeenCalled();
    expect(store.getState().phase).toBe("error");
  });

  it("stays on Speaking until the reply has finished playing here, so a press still interrupts", async () => {
    const { controller, store, socket, audio, playback } = setup();
    await controller.start("hands_free");
    socket.open();
    socket.receive({ type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 });
    socket.receive({ type: "response.audio", epoch: 4, seq: 2, responseId: "vresp_1", data: "AAAA" });
    socket.receive({ type: "state", epoch: 4, seq: 3, state: "speaking" });
    // The gateway is done sending; the speakers are not done playing.
    socket.receive({ type: "state", epoch: 4, seq: 4, state: "listening" });
    expect(store.getState().phase).toBe("speaking");
    const onIdle = vi.mocked(audio.createPlayback).mock.calls[0]?.[1];
    expect(onIdle).toBeTypeOf("function");
    playback.flush();
    onIdle?.();
    expect(store.getState().phase).toBe("listening");
  });

  it("does not start talk while offline", async () => {
    const original = Object.getOwnPropertyDescriptor(Navigator.prototype, "onLine") ?? Object.getOwnPropertyDescriptor(globalThis.navigator ?? {}, "onLine");
    const nav = (globalThis.navigator ?? ((globalThis as { navigator?: object }).navigator = {})) as object;
    Object.defineProperty(nav, "onLine", { configurable: true, get: () => false });
    try {
      const { controller, store, transport } = setup();
      await controller.start("hands_free");
      expect(store.getState().error?.code).toBe("offline");
      expect(transport.createSession).not.toHaveBeenCalled();
    } finally {
      delete (nav as { onLine?: boolean }).onLine;
      if (original) void original;
    }
  });
});

describe("voice client review fixes", () => {
  const READY = { type: "ready", epoch: 4, seq: 1, sessionId: "vs_one", persona: "juniper", audioLocality: "cloud", output: { codec: "pcm_s16le", sampleRateHz: 16000 }, maxSessionMs: 1000 };
  const PTT = () => ({ turnMode: "push_to_talk" as const, persona: "juniper" as const, interruptBySpeaking: true });

  it("never buffers or sends audio outside a push-to-talk hold", async () => {
    const { controller, socket, say } = setup({ defaults: PTT });
    await controller.start();
    say(new Uint8Array([9, 9]));
    socket.open();
    socket.receive(READY);
    say(new Uint8Array([8, 8]));
    expect(socket.sent.filter((frame) => frame.type === "audio")).toEqual([]);
  });

  it("replays a hold that ended before ready as start, audio, stop", async () => {
    const { controller, socket, say } = setup({ defaults: PTT });
    await controller.press();
    say(new Uint8Array([1, 1]));
    controller.release();
    socket.open();
    socket.receive(READY);
    expect(socket.sent.slice(1).map((frame) => frame.type === "capture" ? `capture:${frame.state}` : frame.type)).toEqual(["capture:started", "audio", "capture:stopped"]);
  });

  it("keeps the mic closed when paused while permission was pending", async () => {
    let grant: (value: { isLive(): boolean; stop(): Promise<void> }) => void = () => undefined;
    const { controller, audio, socket } = setup();
    const stop = vi.fn(async () => undefined);
    (audio.startMic as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
    const starting = controller.start("hands_free");
    await vi.waitFor(() => expect(audio.startMic).toHaveBeenCalled());
    await controller.pause();
    grant({ isLive: () => true, stop });
    await starting;
    expect(stop).toHaveBeenCalled();
    socket.open();
    socket.receive(READY);
    expect(socket.sent.at(-1)).toEqual({ type: "pause" });
  });

  it("times out when the socket never reaches ready", async () => {
    vi.useFakeTimers();
    const { controller, store } = setup();
    await controller.start("hands_free");
    await vi.advanceTimersByTimeAsync(8_100);
    expect(store.getState().error?.code).toBe("timeout");
  });

  it("drops late audio from a reply the owner cut off", async () => {
    const { controller, socket, playback } = setup();
    await controller.start("hands_free");
    socket.open();
    socket.receive(READY);
    socket.receive({ type: "response.audio", epoch: 4, seq: 2, responseId: "vresp_cut", data: btoa("\u0000\u0001") });
    controller.interrupt();
    socket.receive({ type: "response.audio", epoch: 4, seq: 3, responseId: "vresp_cut", data: btoa("\u0000\u0001") });
    expect(playback.enqueue).toHaveBeenCalledTimes(1);
  });
});
