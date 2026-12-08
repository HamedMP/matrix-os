import {
  VOICE_SESSION_LIMITS, VoiceClientFrameSchema, DEFAULT_VOICE_PERSONA,
  type SafeVoiceErrorCode, type VoiceClientFrame, type VoiceServerEvent, type VoiceServerFrame,
} from "@matrix-os/contracts/voice-session";
import type { VoiceMediaAdapter, VoiceMediaAdapterSession } from "./adapter.js";
import { createFrameRateGate } from "./limits.js";
import { matchEndOfAnswer } from "./grammar.js";

export const MAX_SAY_CHARS = 500;
export const MAX_NOTED_PER_SESSION = 64;

/** An interview answer, from the owner's own final transcripts or typed input only. */
export interface InterviewAnswer { sessionId: string; ownerId: string; briefId: string; answer: string; source: "voice" | "typed" }

/** The socket as the host needs it; the real one is a Hono/ws WSContext. */
export interface VoiceSocket {
  send(text: string): void;
  close(code?: number, reason?: string): void;
  /** Bytes queued and not yet sent; audio is dropped above the outbound cap. */
  bufferedAmount(): number;
}

export type VoiceEndReason = Extract<VoiceServerFrame, { type: "ended" }>["reason"];

export const WS_CLOSE_NORMAL = 1000;
export const WS_CLOSE_POLICY = 1008;
export const WS_CLOSE_TOO_BIG = 1009;

/**
 * One live voice session on one socket: validates every inbound frame, drives the
 * provider adapter, and stamps every outbound frame with the session epoch and a
 * monotonic seq. Holds no lock across provider I/O; every exit path runs `end`.
 */
export function createVoiceSessionHost(options: {
  sessionId: string;
  epoch: number;
  ownerId: string;
  socket: VoiceSocket;
  adapter: VoiceMediaAdapter;
  maxSessionMs?: number;
  /** The owner's saved "Interrupt by speaking" choice (TK-5), used when the start frame names none. On when unknown. */
  interruptBySpeaking?: boolean;
  /** Interview mode (HR-2) with WS-7's opaque brief id; talk mode otherwise. */
  interview?: { briefId: string; onAnswer(answer: InterviewAnswer): void };
  now?: () => number;
  onEnded(sessionId: string, reason: VoiceEndReason): void;
  log?: (message: string, detail?: string) => void;
}) {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string, detail?: string) => console.warn(`[voice] ${message}`, detail ?? ""));
  const startedAt = now();
  let lastActivity = startedAt;
  let seq = 0;
  let ended = false;
  let paused = false;
  /** When the owner paused (HR-5): the registry keeps a paused session for the resume window, not the idle one. */
  let pausedAt: number | null = null;
  let started = false;
  let backpressureNotified = false;
  let media: VoiceMediaAdapterSession | null = null;
  // The answer so far: final input transcripts since the last "that's it".
  let answerParts: string[] = [];
  let answerChars = 0;
  /** Push-to-talk: audio is forwarded only between capture started and stopped. */
  let capturing = true;
  let turnModeIsPushToTalk = false;
  let noted = 0;
  const connectAbort = new AbortController();
  const inboundGate = createFrameRateGate({ perSecond: VOICE_SESSION_LIMITS.maxInboundFramesPerSecond, now });

  const send = (event: VoiceServerEvent): void => {
    if (ended && event.type !== "ended") return;
    // Audio is dropped first when the socket is backed up; control frames always go.
    if (event.type === "response.audio" && options.socket.bufferedAmount() > VOICE_SESSION_LIMITS.maxOutboundQueueBytes) {
      if (!backpressureNotified) {
        backpressureNotified = true;
        send({ type: "backpressure", droppedAudioMs: 0 });
      }
      return;
    }
    if (event.type === "response.audio") backpressureNotified = false;
    seq += 1;
    try {
      options.socket.send(JSON.stringify({ ...event, epoch: options.epoch, seq }));
    } catch (error: unknown) {
      log("send failed", error instanceof Error ? error.name : typeof error);
    }
  };

  const fail = (code: SafeVoiceErrorCode, retryable: boolean, closeCode = WS_CLOSE_POLICY) => {
    send({ type: "error", code, retryable });
    end("error", closeCode);
  };

  function end(reason: VoiceEndReason, closeCode = WS_CLOSE_NORMAL): void {
    if (ended) return;
    send({ type: "ended", reason });
    ended = true;
    connectAbort.abort();
    try { media?.close(); } catch (error: unknown) { log("adapter close failed", error instanceof Error ? error.name : typeof error); }
    media = null;
    try { options.socket.close(closeCode, reason); } catch (error: unknown) { log("socket close failed", error instanceof Error ? error.name : typeof error); }
    options.onEnded(options.sessionId, reason);
  }

  function onOwnerFinal(text: string, source: "voice" | "typed"): void {
    const interview = options.interview;
    if (!interview) return;
    const { ended: answered, answer } = source === "typed" ? { ended: true, answer: text.trim() } : matchEndOfAnswer(text);
    if (answer) {
      // Bounded as it grows: an answer that reaches the transcript limit ends there.
      const room = VOICE_SESSION_LIMITS.maxTranscriptChars - answerChars;
      const kept = answer.slice(0, Math.max(0, room));
      if (kept) { answerParts.push(kept); answerChars += kept.length + 1; }
    }
    const full = answerParts.join(" ");
    if (!answered && answerChars < VOICE_SESSION_LIMITS.maxTranscriptChars) return;
    answerParts = [];
    answerChars = 0;
    send({ type: "state", state: "thinking" });
    try {
      interview.onAnswer({ sessionId: options.sessionId, ownerId: options.ownerId, briefId: interview.briefId, answer: full, source });
    } catch (error: unknown) {
      log("interview listener failed", error instanceof Error ? error.name : typeof error);
    }
  }

  async function start(frame: Extract<VoiceClientFrame, { type: "start" }>) {
    started = true;
    capturing = frame.turnMode === "hands_free";
    turnModeIsPushToTalk = frame.turnMode === "push_to_talk";
    const persona = frame.persona ?? DEFAULT_VOICE_PERSONA;
    const interruptBySpeaking = frame.interruptBySpeaking ?? options.interruptBySpeaking ?? true;
    // A cleared timer rather than AbortSignal.timeout, so the deadline also ends with the session.
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), VOICE_SESSION_LIMITS.connectTimeoutMs);
    const signal = AbortSignal.any([connectAbort.signal, timeout.signal]);
    try {
      const session = await options.adapter.connect({
        persona, turnMode: frame.turnMode, interruptBySpeaking, signal, emit: (event) => {
          if (ended) return;
          // A provider failure ends the session: the client offers Retry, the registry frees the slot.
          if (event.type === "error") { send(event); end("error", WS_CLOSE_NORMAL); return; }
          // Paused: no reply audio, captions or state changes reach the owner until resume.
          if (paused && (event.type === "response.audio" || event.type === "response.segment" || event.type === "state")) return;
          send(event);
          // Only the adapter's transcription of the owner's input can end an answer; model output never does.
          if (event.type === "transcript.final") onOwnerFinal(event.text, "voice");
        },
        ...(frame.locale ? { locale: frame.locale } : {}),
      });
      if (ended) { session.close(); return; }
      if (timeout.signal.aborted) { session.close(); fail("timeout", true); return; }
      media = session;
      send({
        type: "ready", sessionId: options.sessionId, persona, audioLocality: options.adapter.audioLocality,
        output: { codec: "pcm_s16le", sampleRateHz: options.adapter.outputSampleRateHz },
        maxSessionMs: options.maxSessionMs ?? VOICE_SESSION_LIMITS.maxSessionMs,
      });
    } catch (error: unknown) {
      if (ended) return;
      // Coarse class only: provider names and messages stay out of logs and frames.
      log("adapter connect failed", error instanceof Error ? error.name : typeof error);
      fail(timeout.signal.aborted ? "timeout" : "provider_unavailable", true);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    sessionId: options.sessionId,
    ownerId: options.ownerId,
    startedAt,
    lastActivity: () => lastActivity,
    /** Null unless paused; a repeated pause keeps the first time. */
    pausedAt: () => pausedAt,
    isEnded: () => ended,
    end,
    /** HR-3: a server-side caller speaks a line; bounded, never reachable from a client frame. */
    say(text: string): boolean {
      const line = text.trim();
      if (ended || !media || !line || line.length > MAX_SAY_CHARS) return false;
      media.say(line);
      return true;
    },
    /** HR-2: a "Noted" chip; bounded per session. */
    note(note: { noteId: string; text: string; detail?: string }): boolean {
      if (ended || noted >= MAX_NOTED_PER_SESSION) return false;
      noted += 1;
      send({ type: "noted", noteId: note.noteId, text: note.text.slice(0, 280), ...(note.detail ? { detail: note.detail.slice(0, 80) } : {}) });
      return true;
    },
    receive(raw: string | ArrayBuffer | Uint8Array): void {
      if (ended) return;
      if (typeof raw !== "string") { fail("invalid_frame", false); return; }
      if (Buffer.byteLength(raw) > VOICE_SESSION_LIMITS.maxFrameBytes) { fail("invalid_frame", false, WS_CLOSE_TOO_BIG); return; }
      if (!inboundGate()) { fail("invalid_frame", false); return; }
      let json: unknown;
      try { json = JSON.parse(raw); } catch (error: unknown) {
        log("frame not JSON", error instanceof Error ? error.name : typeof error);
        fail("invalid_frame", false);
        return;
      }
      const parsed = VoiceClientFrameSchema.safeParse(json);
      if (!parsed.success) { fail("invalid_frame", false); return; }
      const frame = parsed.data;
      if (frame.type === "ping") { send({ type: "pong", t: frame.t }); return; }
      lastActivity = now();
      if (frame.type === "start") {
        if (started) { fail("invalid_frame", false); return; }
        void start(frame);
        return;
      }
      if (frame.type === "end") { end("user"); return; }
      // Everything else needs a connected adapter; frames before `ready` are a client bug.
      if (!media) { fail("invalid_frame", false); return; }
      switch (frame.type) {
        case "audio": if (!paused && capturing) media.sendAudio(frame.data); return;
        case "capture": if (turnModeIsPushToTalk) capturing = frame.state === "started"; media.setCapture(frame.state); return;
        case "text_input":
          // Interview mode with the mic unavailable: a typed answer is the whole answer (HR-2 fallback).
          if (options.interview) { send({ type: "transcript.final", turnId: `vturn_typed${lastActivity}`, text: frame.text }); onOwnerFinal(frame.text, "typed"); return; }
          media.sendText(frame.text);
          return;
        case "interrupt": media.interrupt(frame.responseId, frame.playedThroughMs); return;
        case "playback_ack": return;
        // Confirmations are issued by the approvals bridge (B4, with WS-5); until then there is nothing to answer.
        case "confirmation.answer": log("confirmation answer without a pending card"); return;
        case "pause": paused = true; pausedAt ??= lastActivity; media.setCapture("stopped"); send({ type: "state", state: "paused" }); return;
        case "resume": paused = false; pausedAt = null; send({ type: "state", state: "listening" }); return;
        default: { const unreachable: never = frame; return unreachable; }
      }
    },
  };
}
export type VoiceSessionHost = ReturnType<typeof createVoiceSessionHost>;
