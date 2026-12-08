import {
  VOICE_SESSION_LIMITS, VoiceServerFrameSchema,
  type CreateVoiceSessionResponse, type VoiceCapabilities, type VoicePersonaId, type VoiceSurfaceSchema,
} from "@matrix-os/contracts/voice-session";
import type { z } from "zod/v4";
import { base64ToBytes, bytesToBase64, INPUT_BYTES_PER_MS, PreRollBuffer } from "./pcm.js";
import { talkError, type TalkError } from "./talk-model.js";
import type { TalkStore } from "./talk-store.js";
import type { MicCapture, ReplyPlayback } from "./audio-io.js";
import { createBargeInDetector } from "./barge-in.js";

// swarm-stub: `client.voice` (capabilities, sessions.open/end) from WS-2's client core.
// Renderers adapt their authenticated gateway transport to this until it lands.
export interface VoiceTransport {
  capabilities(signal: AbortSignal): Promise<VoiceCapabilities>;
  createSession(body: { mode: "talk" | "interview"; turnMode: "hands_free" | "push_to_talk"; surface: z.infer<typeof VoiceSurfaceSchema>; briefId?: string }, signal: AbortSignal): Promise<CreateVoiceSessionResponse>;
  openSocket(wsPath: string, ticket: string): VoiceSocketLike | Promise<VoiceSocketLike>;
  endSession(sessionId: string): Promise<void>;
}

/** The parts of a browser WebSocket the controller uses. */
export interface VoiceSocketLike {
  readonly readyState: number;
  /** Bytes queued but not yet sent (browser WebSocket); audio is dropped past MAX_CLIENT_BUFFERED_BYTES. */
  readonly bufferedAmount?: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export class VoiceTransportError extends Error {
  constructor(readonly code: TalkError["code"]) { super(code); this.name = "VoiceTransportError"; }
}

export interface TalkAudio {
  startMic(options: { onChunk(pcm: Uint8Array): void; onLevel(level: number): void; onEnded(): void; deviceId?: string }): Promise<MicCapture>;
  createPlayback(onLevel: (level: number) => void, onIdle?: () => void): ReplyPlayback;
}

const OPEN = 1;

/**
 * Drives one talk session: paints "connecting" first, opens the mic at once and
 * buffers up to 3 s before `ready`, streams 40 ms frames after it, plays replies,
 * stops playback locally on barge-in, and watches the heartbeat.
 */
/** The owner's saved talk settings (Settings · Voice), read at the start of each session. */
export interface TalkDefaults {
  turnMode: "hands_free" | "push_to_talk";
  persona: VoicePersonaId;
  interruptBySpeaking: boolean;
  /** Settings · Voice "Language"; omitted (auto-detect) when unset. */
  locale?: string;
  /** Settings · Voice "Microphone"; the system default when unset. */
  deviceId?: string;
}
/**
 * Product events (spec 2791 observability): no audio, transcript, Chat content or ids.
 * `voice_session_started`, `voice_session_ended`, `voice_barge_in`, `voice_error`.
 */
export type TalkTrack = (event: "voice_session_started" | "voice_session_ended" | "voice_barge_in" | "voice_error", properties: Record<string, string | number | boolean>) => void;

/**
 * About 6 s of 16 kHz PCM16 as base64 JSON: room for the whole 3 s pre-roll burst at ready plus
 * live audio; more queued than this means the link is stalled.
 */
const MAX_CLIENT_BUFFERED_BYTES = 256 * 1024;

/** Joins PCM chunks, in order, into pieces of at most `limit` bytes (even, so samples never split). */
function coalesce(chunks: readonly Uint8Array[], limit: number): Uint8Array[] {
  const max = limit - (limit % 2);
  const out: Uint8Array[] = [];
  let parts: Uint8Array[] = [];
  let size = 0;
  const flush = () => {
    if (size === 0) return;
    const joined = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) { joined.set(part, offset); offset += part.length; }
    out.push(joined);
    parts = [];
    size = 0;
  };
  for (const chunk of chunks) {
    for (let start = 0; start < chunk.length;) {
      const take = Math.min(chunk.length - start, max - size);
      parts.push(chunk.subarray(start, start + take));
      size += take;
      start += take;
      if (size === max) flush();
    }
  }
  flush();
  return out;
}

export function durationBucket(ms: number): string {
  return ms < 30_000 ? "under_30s" : ms < 120_000 ? "under_2m" : ms < 600_000 ? "under_10m" : "10m_plus";
}

const FALLBACK_DEFAULTS: TalkDefaults = { turnMode: "hands_free", persona: "juniper", interruptBySpeaking: true };

export function createTalkController({ transport, audio, store, surface, onLevels, defaults = () => FALLBACK_DEFAULTS, track, timers = globalThis }: {
  transport: VoiceTransport; audio: TalkAudio; store: TalkStore;
  /** The surface, or a getter read at each session start (one host above a Web Desktop/Mobile switch). */
  surface: z.infer<typeof VoiceSurfaceSchema> | (() => z.infer<typeof VoiceSurfaceSchema>);
  /** Input and output levels for the orb and waveform (not stored: they change 25 times a second). */
  onLevels?: (levels: { input: number; output: number }) => void;
  defaults?: () => TalkDefaults;
  track?: TalkTrack;
  timers?: Pick<typeof globalThis, "setInterval" | "clearInterval" | "setTimeout" | "clearTimeout">;
}) {
  let generation = 0;
  let socket: VoiceSocketLike | null = null;
  let mic: MicCapture | null = null;
  let playback: ReplyPlayback | null = null;
  let awaitingPlayback = false;
  const openPlayback = () => {
    const mine = generation;
    playback ??= audio.createPlayback(
      (level) => { levels.output = level; onLevels?.(levels); },
      () => {
        if (mine !== generation || !owns() || !awaitingPlayback) return;
        awaitingPlayback = false;
        store.dispatch({ type: "playback_idle" });
      },
    );
  };
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let abort: AbortController | null = null;
  let ready = false;
  let outputRate = 16_000;
  let lastPong = 0;
  let seq = 0;
  let interruptBySpeaking = true;
  /** Push-to-talk: the talk key or mic is held right now. */
  let holding = false;
  /** Push-to-talk released before `ready`: the queued turn is closed on replay. */
  let releasedBeforeReady = false;
  /** Paused by the owner, possibly before the mic or session exist (HR-5). */
  let pausedLocal = false;
  let resuming: Promise<void> | null = null;
  let locale: string | undefined;
  let deviceId: string | undefined;
  /** Counts start() calls, so a Stop that finishes late cannot close a newer talk. */
  let starts = 0;
  /** Counts stop() calls, so a start waiting on cleanup knows it was cancelled. */
  let stopped = 0;
  /** Replies the owner cut off; their late audio is dropped, never played (bounded). */
  const interrupted: string[] = [];
  const markInterrupted = (responseId: string | null) => {
    if (!responseId || interrupted.includes(responseId)) return;
    interrupted.push(responseId);
    if (interrupted.length > 16) interrupted.shift();
  };
  let readyDeadline: ReturnType<typeof setTimeout> | null = null;
  let readyAt: number | null = null;
  let interview = false;
  const emitTrack: TalkTrack = (event, properties) => {
    try { track?.(event, properties); } catch (error: unknown) { console.warn("[voice] analytics failed:", error instanceof Error ? error.name : typeof error); }
  };
  // Liveness (TK-9): thinking > 15 s says "Still working…", > 45 s fails with Retry.
  let thinkingTimers: Array<ReturnType<typeof setTimeout>> = [];
  let watchedPhase = store.getState().phase;
  const clearThinking = () => { for (const timer of thinkingTimers) timers.clearTimeout(timer); thinkingTimers = []; };
  const currentSurface = typeof surface === "function" ? surface : () => surface;
  /** Owner token for the shared store: this controller acts only on sessions it opened. */
  const ownerId = `talk_${Math.random().toString(36).slice(2, 10)}`;
  const owns = () => store.getState().owner === ownerId;
  const watchPhase = () => {
    if (!owns()) { clearThinking(); return; }
    const phase = store.getState().phase;
    if (phase === watchedPhase) return;
    watchedPhase = phase;
    clearThinking();
    if (phase !== "thinking") return;
    thinkingTimers = [
      timers.setTimeout(() => store.dispatch({ type: "slow" }), VOICE_SESSION_LIMITS.thinkingSlowMs),
      timers.setTimeout(() => { if (owns() && store.getState().phase === "thinking") fail({ code: "timeout", message: "Matrix didn't answer in time. Try again.", retryable: true }); }, VOICE_SESSION_LIMITS.thinkingFailMs),
    ];
  };
  // The store outlives a host (it is shared per renderer): a disposed controller stops watching it,
  // and the next start() watches again (React may remount the same controller).
  let unwatch: (() => void) | null = store.subscribe(watchPhase);
  const ensureWatching = () => { if (!unwatch) { watchedPhase = store.getState().phase; unwatch = store.subscribe(watchPhase); } };
  const endTracked = (reason: string) => {
    if (readyAt === null) return;
    emitTrack("voice_session_ended", { reason, duration_bucket: durationBucket(Date.now() - readyAt) });
    readyAt = null;
  };
  const levels = { input: 0, output: 0 };
  const bargeIn = createBargeInDetector();
  const preRoll = { buffer: new PreRollBuffer(VOICE_SESSION_LIMITS.preRollMs * INPUT_BYTES_PER_MS) };

  const sendFrame = (frame: object): boolean => {
    if (socket?.readyState !== OPEN) return false;
    socket.send(JSON.stringify(frame));
    return true;
  };
  const sendAudio = (pcm: Uint8Array) => {
    // Never queue speech into a stalled connection: drop it while the heartbeat is late or the
    // socket's own send buffer is already past the cap.
    if (store.getState().phase === "reconnecting") return;
    if ((socket?.bufferedAmount ?? 0) > MAX_CLIENT_BUFFERED_BYTES) return;
    seq += 1;
    sendFrame({ type: "audio", seq, data: bytesToBase64(pcm) });
  };

  async function teardown(): Promise<void> {
    generation += 1;
    awaitingPlayback = false;
    abort?.abort();
    abort = null;
    if (heartbeat) timers.clearInterval(heartbeat);
    heartbeat = null;
    if (readyDeadline) timers.clearTimeout(readyDeadline);
    readyDeadline = null;
    const closing = socket;
    socket = null;
    if (closing) {
      closing.onopen = null; closing.onmessage = null; closing.onclose = null; closing.onerror = null;
      try { closing.close(1000, "user"); } catch (error: unknown) { console.warn("[voice] close failed:", error instanceof Error ? error.name : typeof error); }
    }
    const openMic = mic; mic = null;
    const openPlayback = playback; playback = null;
    ready = false;
    preRoll.buffer.drain();
    await Promise.allSettled([openMic?.stop(), openPlayback?.close()]);
  }

  function fail(error: TalkError): void {
    emitTrack("voice_error", { code: error.code });
    endTracked("error");
    void teardown();
    store.dispatch({ type: "fail", error });
  }

  function onChunk(pcm: Uint8Array, mine: number) {
    if (mine !== generation || pausedLocal) return;
    // Push-to-talk: nothing is buffered or sent unless the key or mic is held.
    if (store.getState().turnMode === "push_to_talk" && !holding) return;
    const chunkMs = pcm.length / INPUT_BYTES_PER_MS;
    // With "Interrupt by speaking" off, only the shortcut or a tap interrupts (TK-5).
    if (playback && interruptBySpeaking && bargeIn.feed(levels.input, chunkMs, playback.isPlaying())) {
      // Stop locally in the same tick, then tell the gateway; queued audio is discarded.
      const responseId = store.getState().responseId;
      const detectedAt = performance.now();
      const playedThroughMs = playback.playedMs();
      awaitingPlayback = false;
      playback.flush();
      markInterrupted(responseId);
      store.dispatch({ type: "barge-in" });
      emitTrack("voice_barge_in", { stop_latency_ms: Math.round(performance.now() - detectedAt) });
      if (responseId) sendFrame({ type: "interrupt", responseId, playedThroughMs });
    }
    if (ready) sendAudio(pcm);
    else {
      preRoll.buffer.push(pcm);
      if (!store.getState().bufferingBeforeReady) store.dispatch({ type: "buffering", value: true });
    }
  }

  function openMic(mine: number): Promise<MicCapture> {
    return audio.startMic({
      onChunk: (pcm) => onChunk(pcm, mine),
      onLevel: (level) => { levels.input = level; onLevels?.(levels); },
      onEnded: () => { if (mine === generation) fail(talkError("microphone_lost")); },
      ...(deviceId ? { deviceId } : {}),
    });
  }

  function onMessage(raw: unknown, mine: number) {
    if (mine !== generation || typeof raw !== "string" || raw.length > VOICE_SESSION_LIMITS.maxFrameBytes * 2) return;
    let json: unknown;
    try { json = JSON.parse(raw); } catch (error: unknown) {
      console.warn("[voice] bad frame:", error instanceof Error ? error.name : typeof error);
      return;
    }
    const parsed = VoiceServerFrameSchema.safeParse(json);
    if (!parsed.success) return;
    const frame = parsed.data;
    const before = store.getState();
    if (frame.epoch !== before.epoch || frame.seq <= before.lastSeq) return;
    if ((frame.type === "response.audio" || frame.type === "response.segment") && interrupted.includes(frame.responseId)) return;
    const deferListening = frame.type === "state" && (frame.state === "listening" || frame.state === "idle")
      && before.phase === "speaking" && playback?.isPlaying() === true;
    if (frame.type === "state" || frame.type === "interrupted") awaitingPlayback = deferListening;
    store.dispatch({ type: "frame", frame, ...(deferListening ? { deferListening } : {}) });
    lastPong = Date.now();
    switch (frame.type) {
      case "ready": {
        ready = true;
        readyAt = Date.now();
        emitTrack("voice_session_started", { surface: currentSurface(), mode: store.getState().turnMode, interview });
        outputRate = frame.output.sampleRateHz;
        if (readyDeadline) { timers.clearTimeout(readyDeadline); readyDeadline = null; }
        const drained = preRoll.buffer.drain();
        const queued = pausedLocal ? [] : drained;
        const ptt = store.getState().turnMode === "push_to_talk";
        // Push-to-talk held (or released) before ready: replay start, audio, stop in order.
        if (ptt && (holding || (releasedBeforeReady && queued.length > 0))) sendFrame({ type: "capture", state: "started" });
        // Audio said before `ready` goes once, in order, so the first word is not lost: coalesced into
        // frames up to the audio frame limit, so up to 3 s of pre-roll is a handful of frames, not 75.
        for (const chunk of coalesce(queued, VOICE_SESSION_LIMITS.maxAudioFrameBytes)) sendAudio(chunk);
        if (ptt && releasedBeforeReady && !holding && queued.length > 0) sendFrame({ type: "capture", state: "stopped" });
        releasedBeforeReady = false;
        if (pausedLocal) sendFrame({ type: "pause" });
        return;
      }
      case "response.audio":
        // Audio sent before the gateway saw Pause can still arrive: the local flush must stick.
        if (!pausedLocal) playback?.enqueue(base64ToBytes(frame.data), outputRate);
        return;
      case "interrupted":
        playback?.flush();
        return;
      case "ended":
        endTracked(frame.reason);
        void teardown();
        return;
      case "error":
        emitTrack("voice_error", { code: frame.code });
        endTracked("error");
        void teardown();
        return;
      default:
        return;
    }
  }

  const api = {
    /**
     * Starts talk, or an owner interview (Her onboarding) when `interview` names a
     * brief WS-7 registered: same ticket, socket and answer path as respondents.
     */
    async start(requestedMode?: "hands_free" | "push_to_talk", requestedPersona?: VoicePersonaId, options: { interview?: { briefId: string }; ticketed?: { sessionId: string; ticket: string; wsPath: string; epoch: number } } = {}): Promise<void> {
      const saved = defaults();
      const turnMode = requestedMode ?? saved.turnMode;
      const persona = requestedPersona ?? saved.persona;
      interruptBySpeaking = saved.interruptBySpeaking;
      locale = saved.locale && saved.locale !== "auto" ? saved.locale : undefined;
      deviceId = saved.deviceId ?? undefined;
      interview = Boolean(options.interview);
      starts += 1;
      const myStart = starts;
      const stoppedAtStart = stopped;
      pausedLocal = false;
      releasedBeforeReady = false;
      ensureWatching();
      // Paint first (TK-2): the listening affordance appears in the same frame as the key.
      store.dispatch({ type: "open", turnMode, persona, owner: ownerId });
      if (typeof navigator !== "undefined" && navigator.onLine === false) { fail(talkError("offline")); return; }
      await teardown();
      // A Stop (or a newer start) during cleanup cancels this start: it must not open a mic.
      if (starts !== myStart || stopped > stoppedAtStart) return;
      const mine = generation;
      abort = new AbortController();
      // One connect deadline from the gesture through `ready` (TK-2): the permission prompt, the
      // ticket and the socket upgrade all count against it; nothing restarts it.
      const deadline = new AbortController();
      readyDeadline = timers.setTimeout(() => {
        if (mine !== generation || ready) return;
        deadline.abort();
        fail(talkError("timeout"));
      }, VOICE_SESSION_LIMITS.connectTimeoutMs);
      const signal = AbortSignal.any([abort.signal, deadline.signal]);
      let micOpened: Awaited<ReturnType<typeof openMic>> | null = null;
      try {
        micOpened = await openMic(mine);
      } catch (error: unknown) {
        if (mine !== generation) return;
        console.warn("[voice] microphone unavailable:", error instanceof Error ? error.name : typeof error);
        // An interview another service opened still works by typing; talk needs the mic.
        if (!options.ticketed) { fail(talkError("microphone_denied", false)); return; }
        store.dispatch({ type: "mic_unavailable" });
      }
      // A newer start may own `mic` by now: this one only ever stops its own.
      if (mine !== generation) { await micOpened?.stop(); return; }
      if (pausedLocal) await micOpened?.stop();
      else mic = micOpened;
      // Closing a paused mic is async: a Stop in the meantime cancels this start.
      if (mine !== generation) return;
      if (!pausedLocal) {
        try {
          openPlayback();
        } catch (error: unknown) {
          // No speakers (AudioContext refused): release the mic now, not at the connect deadline.
          console.warn("[voice] reply playback unavailable:", error instanceof Error ? error.name : typeof error);
          fail(talkError("unavailable"));
          return;
        }
      }
      let session: { sessionId: string; ticket: string; wsPath: string; epoch: number };
      try {
        // A session another service already opened (Discover interviews) comes with its own ticket.
        session = options.ticketed ? options.ticketed : await transport.createSession(options.interview
          ? { mode: "interview", turnMode, surface: currentSurface(), briefId: options.interview.briefId }
          : { mode: "talk", turnMode, surface: currentSurface() }, signal);
      } catch (error: unknown) {
        if (mine !== generation) return;
        fail(error instanceof VoiceTransportError ? talkError(error.code) : talkError(signal.aborted ? "timeout" : "provider_unavailable"));
        return;
      }
      if (mine !== generation) return;
      store.dispatch({ type: "session", sessionId: session.sessionId, epoch: session.epoch });
      let opened: VoiceSocketLike;
      try {
        opened = await transport.openSocket(session.wsPath, session.ticket);
      } catch (error: unknown) {
        if (mine === generation) { console.warn("[voice] socket failed:", error instanceof Error ? error.name : typeof error); fail(talkError("provider_unavailable")); }
        return;
      }
      if (mine !== generation) { opened.close(1000, "user"); return; }
      socket = opened;
      opened.onopen = () => {
        if (mine !== generation) return;
        sendFrame({ type: "start", turnMode, persona: store.getState().persona, interruptBySpeaking, ...(locale ? { locale } : {}), input: { codec: "pcm_s16le", sampleRateHz: 16_000 } });
        lastPong = Date.now();
        heartbeat = timers.setInterval(() => {
          sendFrame({ type: "ping", t: Date.now() });
          const silentMs = Date.now() - lastPong;
          // A half-open socket still reports OPEN: past the offline mark the session ends (mic released,
          // Try again offered) instead of queueing speech that would go out after recovery.
          if (silentMs >= VOICE_SESSION_LIMITS.heartbeatOfflineMs) { fail(talkError("offline")); return; }
          store.dispatch({ type: "heartbeat", status: silentMs >= VOICE_SESSION_LIMITS.heartbeatIntervalMs + VOICE_SESSION_LIMITS.heartbeatReconnectingMs ? "reconnecting" : "ok" });
        }, VOICE_SESSION_LIMITS.heartbeatIntervalMs);
      };
      opened.onmessage = (event) => onMessage(event.data, mine);
      opened.onclose = () => { if (mine === generation && store.getState().phase !== "ended" && store.getState().phase !== "error") fail(talkError("provider_unavailable")); };
      opened.onerror = () => { if (mine === generation) console.warn("[voice] socket error"); };
    },
    /** Typed input; in an interview it is the whole answer (the mic-unavailable fallback). */
    /** Typed input; true only when it went out on a ready session (callers keep the text otherwise). */
    sendText(text: string): boolean {
      const trimmed = text.trim().slice(0, VOICE_SESSION_LIMITS.maxTextInputChars);
      if (!trimmed || !ready) return false;
      return sendFrame({ type: "text_input", text: trimmed });
    },
    /** Push-to-talk boundaries. */
    /** Joins a session a server-side service opened (WS-12 Discover), with its single-use ticket. */
    attach(ticketed: { sessionId: string; ticket: string; wsPath: string; epoch: number }, turnMode: "hands_free" | "push_to_talk" = "hands_free"): Promise<void> {
      return api.start(turnMode, undefined, { ticketed });
    },
    /** A tap on the confirmation card; the gateway resolves it once, racing any spoken answer. */
    answerConfirmation(confirmationId: string, decision: "approve" | "cancel"): void {
      sendFrame({ type: "confirmation.answer", confirmationId, decision });
    },
    /** Push-to-talk boundaries: held is "started", released is "stopped" (release to send). */
    capture(state: "started" | "stopped"): void {
      // One queued turn before ready: a second hold waits until the first has been sent, so the
      // two utterances never merge into a single provider turn.
      if (!ready && releasedBeforeReady && !holding) return;
      if (state === "stopped" && holding && !ready) releasedBeforeReady = true;
      holding = state === "started";
      if (ready) sendFrame({ type: "capture", state });
    },
    /**
     * The talk key or titlebar mic went down: hands-free taps start and end talk;
     * push-to-talk starts the session if needed and opens a turn.
     */
    async press(): Promise<void> {
      const state = store.getState();
      if (state.open && state.phase !== "error" && state.phase !== "ended") {
        if (state.turnMode === "push_to_talk") { api.capture("started"); return; }
        // An explicit press during a reply cuts it off and keeps talking (End talk is the × button).
        if (state.phase === "speaking" && state.responseId) { api.interrupt(); return; }
        await api.stop();
        return;
      }
      const mode = defaults().turnMode;
      holding = mode === "push_to_talk";
      await api.start(mode);
    },
    /**
     * Press and hold (the Web Mobile rabbit): always a push-to-talk turn. An open session is
     * reused (a hands-free one is already listening); otherwise one starts held.
     */
    async hold(): Promise<void> {
      const state = store.getState();
      if (state.open && state.phase !== "error" && state.phase !== "ended") {
        if (state.turnMode === "push_to_talk") api.capture("started");
        return;
      }
      holding = true;
      await api.start("push_to_talk");
    },
    /** The talk key or mic was released: in push-to-talk this sends the turn. */
    release(): void {
      if (holding && store.getState().turnMode === "push_to_talk") api.capture("stopped");
      holding = false;
    },
    /** The shortcut or a tap interrupts a reply even with interrupt-by-speaking off. */
    interrupt(): void {
      const responseId = store.getState().responseId;
      if (!responseId || !playback) return;
      const playedThroughMs = playback.playedMs();
      awaitingPlayback = false;
      playback.flush();
      markInterrupted(responseId);
      store.dispatch({ type: "barge-in" });
      sendFrame({ type: "interrupt", responseId, playedThroughMs });
    },
    /** HR-5: the mic is released at once (the light goes off); the session stays resumable. */
    async pause(): Promise<void> {
      pausedLocal = true;
      awaitingPlayback = false;
      // Pause ends any push-to-talk hold: after Resume a new press opens the next turn.
      holding = false;
      releasedBeforeReady = false;
      // Speech buffered while connecting is dropped: nothing reaches the provider after the mic shows off.
      preRoll.buffer.drain();
      if (ready) sendFrame({ type: "pause" });
      // Paused talk holds no audio devices: the speakers' context closes too and reopens on Resume.
      const openPlaybackNow = playback;
      playback = null;
      const open = mic;
      mic = null;
      levels.input = 0;
      onLevels?.(levels);
      await Promise.allSettled([open?.stop(), openPlaybackNow?.close()]);
    },
    resume(): Promise<void> {
      pausedLocal = false;
      // One reopen at a time: repeated Resume presses share it rather than opening a second mic.
      if (resuming) return resuming;
      if (mic || !store.getState().open) return Promise.resolve();
      const mine = generation;
      resuming = (async () => {
        try {
          const reopened = await openMic(mine);
          if (mine !== generation || pausedLocal) { await reopened.stop(); return; }
          mic = reopened;
          openPlayback();
          if (ready) sendFrame({ type: "resume" });
        } catch (error: unknown) {
          if (mine !== generation) return;
          console.warn("[voice] microphone unavailable on resume:", error instanceof Error ? error.name : typeof error);
          fail(talkError("microphone_denied", false));
        } finally {
          resuming = null;
        }
      })();
      return resuming;
    },
    setPersona(persona: VoicePersonaId): void { store.dispatch({ type: "persona", persona }); },
    /** Stops watching the shared store and clears liveness timers (host unmount); start() resumes. */
    dispose(): void {
      // A late dispose must not stop watching a live session this controller itself reopened
      // (a reused controller); another host's session never keeps it subscribed.
      if (store.getState().open && owns()) return;
      unwatch?.();
      unwatch = null;
      clearThinking();
    },
    async stop(): Promise<void> {
      const sessionId = store.getState().sessionId;
      holding = false;
      endTracked("user");
      sendFrame({ type: "end", reason: "user" });
      const startsBefore = starts;
      stopped += 1;
      await teardown();
      // A start that began while devices were releasing owns the store now.
      if (starts === startsBefore && owns()) store.dispatch({ type: "close" });
      if (sessionId) await transport.endSession(sessionId).catch((error: unknown) => console.warn("[voice] end failed:", error instanceof Error ? error.name : typeof error));
    },
    isActive: () => store.getState().open,
  };
  return api;
}
export type TalkController = ReturnType<typeof createTalkController>;
