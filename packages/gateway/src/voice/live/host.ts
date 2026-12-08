import {
  VOICE_SESSION_LIMITS, VoiceClientFrameSchema, DEFAULT_VOICE_PERSONA,
  type SafeVoiceErrorCode, type VoiceServerEvent, type VoiceServerFrame,
} from "@matrix-os/contracts/voice-session";
import type { VoiceMediaAdapter, VoiceMediaAdapterSession } from "./adapter.js";
import { createFrameRateGate } from "./limits.js";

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
  let started = false;
  let backpressureNotified = false;
  let media: VoiceMediaAdapterSession | null = null;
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

  async function start(frame: { turnMode: "hands_free" | "push_to_talk"; persona?: "juniper" | "sage" | "ember" | "atlas"; locale?: string }) {
    started = true;
    const persona = frame.persona ?? DEFAULT_VOICE_PERSONA;
    // A cleared timer rather than AbortSignal.timeout, so the deadline also ends with the session.
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), VOICE_SESSION_LIMITS.connectTimeoutMs);
    const signal = AbortSignal.any([connectAbort.signal, timeout.signal]);
    try {
      const session = await options.adapter.connect({
        persona, turnMode: frame.turnMode, signal, emit: (event) => { if (!ended) send(event); },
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
    isEnded: () => ended,
    end,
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
        case "audio": if (!paused) media.sendAudio(frame.data); return;
        case "capture": media.setCapture(frame.state); return;
        case "text_input": media.sendText(frame.text); return;
        case "interrupt": media.interrupt(frame.responseId, frame.playedThroughMs); return;
        case "playback_ack": return;
        case "pause": paused = true; media.setCapture("stopped"); send({ type: "state", state: "paused" }); return;
        case "resume": paused = false; send({ type: "state", state: "listening" }); return;
        default: { const unreachable: never = frame; return unreachable; }
      }
    },
  };
}
export type VoiceSessionHost = ReturnType<typeof createVoiceSessionHost>;
