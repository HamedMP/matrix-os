import {
  VOICE_SESSION_LIMITS, VoiceClientFrameSchema, DEFAULT_VOICE_PERSONA,
  type SafeVoiceErrorCode, type VoiceClientFrame, type VoicePersonaId, type VoiceServerEvent, type VoiceServerFrame,
} from "@matrix-os/contracts/voice-session";
import type { VoiceMediaAdapter, VoiceMediaAdapterSession } from "./adapter.js";
import { isVoicedPcm16, pcm16DurationMs } from "./energy.js";
import { createFrameRateGate } from "./limits.js";
import { matchEndOfAnswer } from "./grammar.js";

export const MAX_SAY_CHARS = 500;
export const MAX_NOTED_PER_SESSION = 64;
const MAX_OUTBOUND_BYTES = VOICE_SESSION_LIMITS.maxOutboundQueueBytes;
const OUTBOUND_RESUME_BYTES = MAX_OUTBOUND_BYTES / 2;
const MAX_SERVER_FRAME_HEADER_BYTES = 10;

/** An interview answer, from the owner's own final transcripts or typed input only. */
export interface InterviewAnswer { sessionId: string; ownerId: string; briefId: string; answer: string; source: "voice" | "typed" }

/** The socket as the host needs it; the real one is a Hono/ws WSContext. */
export interface VoiceSocket {
  send(text: string): void;
  close(code?: number, reason?: string): void;
  /** Bytes queued and not yet sent, for the cap on every outbound frame. */
  bufferedAmount(): number;
}

export type VoiceEndReason = Extract<VoiceServerFrame, { type: "ended" }>["reason"];

export const WS_CLOSE_NORMAL = 1000;
export const WS_CLOSE_POLICY = 1008;
export const WS_CLOSE_TOO_BIG = 1009;
const WS_CLOSE_TRY_AGAIN = 1013;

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
  /** This session's own length, never above the general limit; the host ends it as `max_duration`. */
  maxSessionMs?: number;
  /**
   * The voice and language a respondent grant's issuer chose. Where one is set, the
   * client's start frame cannot change it.
   */
  fixed?: { persona?: VoicePersonaId; locale?: string };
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
  const requestedMs = options.maxSessionMs ?? VOICE_SESSION_LIMITS.maxSessionMs;
  const maxSessionMs = Number.isFinite(requestedMs) && requestedMs > 0 ? Math.min(requestedMs, VOICE_SESSION_LIMITS.maxSessionMs) : VOICE_SESSION_LIMITS.maxSessionMs;
  /**
   * The last sign the owner is there: speech above the voice threshold, typed input,
   * a control (talk key, pause, interrupt) or a turn the provider heard. An open mic's
   * silent frames and the heartbeat are not signs, so a walked-away owner idles out.
   */
  let lastActivity = startedAt;
  /** When the reply audio sent so far finishes playing: the owner is being spoken to until then. */
  let spokenUntil = startedAt;
  let seq = 0;
  let ended = false;
  let paused = false;
  /** When the owner paused (HR-5): the registry keeps a paused session for the resume window, not the idle one. */
  let pausedAt: number | null = null;
  let started = false;
  let backpressureNotified = false;
  let outboundTimeout: ReturnType<typeof setTimeout> | null = null;
  let outboundControlLost = false;
  let media: VoiceMediaAdapterSession | null = null;
  // The answer so far: final input transcripts since the last "that's it", at most maxTranscriptChars.
  let answerSoFar = "";
  /** Push-to-talk: audio is forwarded only between capture started and stopped. */
  let capturing = true;
  let turnModeIsPushToTalk = false;
  let noted = 0;
  const connectAbort = new AbortController();
  // The session's own length is kept here, to the timer's precision; the registry's sweep is the backstop.
  const lengthTimer = setTimeout(() => end("max_duration"), maxSessionMs);
  lengthTimer.unref?.();
  const inboundGate = createFrameRateGate({ perSecond: VOICE_SESSION_LIMITS.maxInboundFramesPerSecond, now });

  function writeFrame(event: VoiceServerEvent): boolean {
    const text = JSON.stringify({ ...event, epoch: options.epoch, seq: seq + 1 });
    const bytes = Buffer.byteLength(text) + MAX_SERVER_FRAME_HEADER_BYTES;
    if (options.socket.bufferedAmount() + bytes > MAX_OUTBOUND_BYTES) return false;
    try {
      options.socket.send(text);
      seq += 1;
      return true;
    } catch (error: unknown) {
      log("send failed", error instanceof Error ? error.name : typeof error);
      return false;
    }
  }

  function watchOutboundBackpressure(droppedControl: boolean): void {
    outboundControlLost ||= droppedControl;
    if (outboundTimeout) return;
    outboundTimeout = setTimeout(() => {
      outboundTimeout = null;
      if (!outboundControlLost && options.socket.bufferedAmount() <= OUTBOUND_RESUME_BYTES) {
        backpressureNotified = false;
        return;
      }
      // Use the retryable close code even when the error frame cannot fit.
      fail("provider_unavailable", true, WS_CLOSE_TRY_AGAIN);
    }, VOICE_SESSION_LIMITS.heartbeatOfflineMs);
    outboundTimeout.unref?.();
  }

  function send(event: VoiceServerEvent): boolean {
    if (ended && event.type !== "ended") return false;
    const closing = event.type === "error" || event.type === "ended";
    if (outboundControlLost && !closing) return false;
    if (!writeFrame(event)) {
      if (!closing) {
        const audio = event.type === "response.audio";
        watchOutboundBackpressure(!audio);
        if (audio && !backpressureNotified) {
          backpressureNotified = true;
          writeFrame({ type: "backpressure", droppedAudioMs: 0 });
        }
      }
      return false;
    }
    if (event.type === "response.audio") {
      backpressureNotified = false;
      spokenUntil = Math.max(spokenUntil, now()) + pcm16DurationMs(event.data, options.adapter.outputSampleRateHz);
    }
    return true;
  }

  const fail = (code: SafeVoiceErrorCode, retryable: boolean, closeCode = WS_CLOSE_POLICY) => {
    send({ type: "error", code, retryable });
    end("error", closeCode);
  };

  function end(reason: VoiceEndReason, closeCode = WS_CLOSE_NORMAL): void {
    if (ended) return;
    send({ type: "ended", reason });
    ended = true;
    clearTimeout(lengthTimer);
    if (outboundTimeout) clearTimeout(outboundTimeout);
    connectAbort.abort();
    try { media?.close(); } catch (error: unknown) { log("adapter close failed", error instanceof Error ? error.name : typeof error); }
    media = null;
    try { options.socket.close(closeCode, reason); } catch (error: unknown) { log("socket close failed", error instanceof Error ? error.name : typeof error); }
    options.onEnded(options.sessionId, reason);
  }

  function onOwnerFinal(text: string, source: "voice" | "typed"): void {
    const interview = options.interview;
    if (!interview) return;
    // Bounded as it grows: an answer that reaches the transcript limit ends there.
    const soFar = [answerSoFar, text.trim()].filter(Boolean).join(" ").slice(0, VOICE_SESSION_LIMITS.maxTranscriptChars);
    // The grammar reads the whole answer, once per turn: a closing phrase the provider split across transcripts still ends it.
    const { ended: answered, answer } = source === "typed" ? { ended: true, answer: soFar } : matchEndOfAnswer(soFar);
    if (!answered && soFar.length < VOICE_SESSION_LIMITS.maxTranscriptChars) { answerSoFar = soFar; return; }
    answerSoFar = "";
    send({ type: "state", state: "thinking" });
    try {
      interview.onAnswer({ sessionId: options.sessionId, ownerId: options.ownerId, briefId: interview.briefId, answer, source });
    } catch (error: unknown) {
      log("interview listener failed", error instanceof Error ? error.name : typeof error);
    }
  }

  async function start(frame: Extract<VoiceClientFrame, { type: "start" }>) {
    started = true;
    capturing = frame.turnMode === "hands_free";
    turnModeIsPushToTalk = frame.turnMode === "push_to_talk";
    const persona = options.fixed?.persona ?? frame.persona ?? DEFAULT_VOICE_PERSONA;
    const locale = options.fixed?.locale ?? frame.locale;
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
          // A turn the provider heard or answered is activity; an interruption also ends the reply's playing time.
          if (event.type === "transcript.provisional" || event.type === "transcript.final" || event.type === "response.segment" || event.type === "interrupted") lastActivity = now();
          if (event.type === "interrupted") spokenUntil = lastActivity;
          const sent = send(event);
          // Only the adapter's transcription of the owner's input can end an answer; model output never does.
          if (sent && event.type === "transcript.final") onOwnerFinal(event.text, "voice");
        },
        ...(locale ? { locale } : {}),
      });
      if (ended) { session.close(); return; }
      if (timeout.signal.aborted) { session.close(); fail("timeout", true); return; }
      media = session;
      send({
        type: "ready", sessionId: options.sessionId, persona, audioLocality: options.adapter.audioLocality,
        output: { codec: "pcm_s16le", sampleRateHz: options.adapter.outputSampleRateHz },
        maxSessionMs,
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
    maxSessionMs,
    /** For the idle deadline: the owner's last sign of presence, or the end of the reply still playing to them. */
    lastActivity: () => Math.max(lastActivity, spokenUntil),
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
      if (ended || outboundControlLost) return;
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
      // Audio counts only when it is voiced (below); a playback report is about a reply already counted.
      if (frame.type !== "audio" && frame.type !== "playback_ack") lastActivity = now();
      if (frame.type === "start") {
        if (started) { fail("invalid_frame", false); return; }
        void start(frame);
        return;
      }
      if (frame.type === "end") { end("user"); return; }
      // Everything else needs a connected adapter; frames before `ready` are a client bug.
      if (!media) { fail("invalid_frame", false); return; }
      switch (frame.type) {
        case "audio":
          if (paused || !capturing) return;
          if (isVoicedPcm16(frame.data)) lastActivity = now();
          media.sendAudio(frame.data);
          return;
        case "capture": if (turnModeIsPushToTalk) capturing = frame.state === "started"; media.setCapture(frame.state); return;
        case "text_input":
          // Interview mode with the mic unavailable: a typed answer is the whole answer (HR-2 fallback).
          if (options.interview) {
            if (send({ type: "transcript.final", turnId: `vturn_typed${lastActivity}`, text: frame.text })) onOwnerFinal(frame.text, "typed");
            return;
          }
          media.sendText(frame.text);
          return;
        // The client has stopped the playback: nothing is being spoken to the owner any more.
        case "interrupt": spokenUntil = lastActivity; media.interrupt(frame.responseId, frame.playedThroughMs); return;
        case "playback_ack": return;
        // Confirmations are issued by the approvals bridge (B4, with WS-5); until then there is nothing to answer.
        case "confirmation.answer": log("confirmation answer without a pending card"); return;
        // Pause flushes the client's playback too; the resume window, not the idle one, applies from here.
        case "pause": paused = true; pausedAt ??= lastActivity; spokenUntil = lastActivity; media.setCapture("stopped"); send({ type: "state", state: "paused" }); return;
        case "resume": paused = false; pausedAt = null; send({ type: "state", state: "listening" }); return;
        default: { const unreachable: never = frame; return unreachable; }
      }
    },
  };
}
export type VoiceSessionHost = ReturnType<typeof createVoiceSessionHost>;
