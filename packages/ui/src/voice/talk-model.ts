import { VOICE_SESSION_LIMITS, type SafeVoiceErrorCode, type VoicePersonaId, type VoiceServerFrame } from "@matrix-os/contracts/voice-session";

/** What the orb and talk bar show (TK-3); "connecting" paints the moment talk starts (TK-2). */
export type TalkPhase = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "paused" | "reconnecting" | "offline" | "ended" | "error";

export interface TalkCaption {
  id: string;
  who: "you" | "matrix";
  text: string;
  /** Faint ink until the gateway's final transcript or the reply's final segment. */
  provisional: boolean;
}

export interface TalkState {
  open: boolean;
  phase: TalkPhase;
  sessionId: string | null;
  /** The controller that opened this session; only it may close, fail or time it out (hosts share the store). */
  owner: string | null;
  /** The microphone could not open; an attached interview continues by typing (text_input). */
  micOff: boolean;
  epoch: number;
  lastSeq: number;
  persona: VoicePersonaId;
  turnMode: "hands_free" | "push_to_talk";
  captions: TalkCaption[];
  error: TalkError | null;
  /** The reply being played; barge-in interrupts this one. */
  responseId: string | null;
  /** Shown while audio captured before `ready` waits ("Connecting…"). */
  bufferingBeforeReady: boolean;
  /** Thinking for more than 15 s: "Still working…" (TK-9). */
  slow: boolean;
  /** Interview "Noted" chips, newest last, at most 20. */
  notes: Array<{ noteId: string; text: string; detail?: string }>;
  /** Where the owner's audio is turned into text, from `ready` (HR-4). */
  audioLocality: "on_device" | "cloud" | null;
  /** Action chips from canonical tool events only (TK-7), newest last, at most 20. */
  chips: TalkChip[];
  /** The one pending risky-action card (TK-8). */
  confirmation: TalkConfirmation | null;
  /** How the last card ended, shown briefly ("Already answered"). */
  confirmationResult: { confirmationId: string; outcome: "approved" | "cancelled" | "expired" | "already_answered" | "needs_tap"; source: "voice" | "tap" | "timeout" } | null;
}

export interface TalkChip { chipId: string; status: "started" | "done" | "failed"; label: string; computer?: string }
export interface TalkConfirmation { confirmationId: string; label: string; computer?: string; destructive: boolean; actionLabel: string; expiresInMs: number }

export type TalkError = { code: SafeVoiceErrorCode | "update_required" | "offline"; message: string; retryable: boolean };

export const INITIAL_TALK_STATE: TalkState = Object.freeze({
  open: false, phase: "idle", sessionId: null, owner: null, micOff: false, epoch: 0, lastSeq: 0, persona: "juniper", turnMode: "hands_free",
  captions: [], error: null, responseId: null, bufferingBeforeReady: false, slow: false, notes: [], audioLocality: null, chips: [], confirmation: null, confirmationResult: null,
}) as TalkState;

const ERROR_COPY: Record<TalkError["code"], string> = {
  session_limit_reached: "Too many voice sessions. Try again in a minute.",
  unavailable: "Talk isn't available on this computer right now. You can still dictate.",
  allowance_exhausted: "You're out of voice time for now.",
  microphone_denied: "Matrix can't use your microphone. Allow it, or type instead.",
  provider_unavailable: "Voice couldn't connect. Try again.",
  timeout: "Voice took too long to connect. Try again.",
  invalid_frame: "Voice stopped unexpectedly. Start again.",
  invalid_ticket: "Voice stopped unexpectedly. Start again.",
  microphone_lost: "Your microphone disconnected. Type instead, or plug it back in.",
  update_required: "Update your computer to use talk.",
  offline: "You're offline. Talk will be back when you reconnect.",
};

export function talkError(code: TalkError["code"], retryable = true): TalkError {
  return { code, message: ERROR_COPY[code], retryable };
}

export type TalkEvent =
  | { type: "open"; turnMode: TalkState["turnMode"]; persona?: VoicePersonaId; owner?: string }
  | { type: "mic_unavailable" }
  | { type: "session"; sessionId: string; epoch: number }
  | { type: "frame"; frame: VoiceServerFrame; deferListening?: boolean }
  | { type: "playback_idle" }
  | { type: "buffering"; value: boolean }
  | { type: "heartbeat"; status: "ok" | "reconnecting" | "offline" }
  | { type: "barge-in" }
  | { type: "persona"; persona: VoicePersonaId }
  | { type: "fail"; error: TalkError }
  | { type: "confirmation_expired"; confirmationId: string }
  | { type: "slow" }
  | { type: "close" };

function upsertCaption(captions: readonly TalkCaption[], caption: TalkCaption): TalkCaption[] {
  const index = captions.findIndex((entry) => entry.id === caption.id);
  const next = index >= 0 ? captions.map((entry, at) => (at === index ? caption : entry)) : [...captions, caption];
  return next.length > VOICE_SESSION_LIMITS.maxCaptionSegments ? next.slice(next.length - VOICE_SESSION_LIMITS.maxCaptionSegments) : next;
}

function applyFrame(state: TalkState, frame: VoiceServerFrame, deferListening: boolean): TalkState {
  // Linearizability: frames from an older epoch, or replayed seqs, never touch the UI.
  if (frame.epoch !== state.epoch || frame.seq <= state.lastSeq) return state;
  const base = { ...state, lastSeq: frame.seq };
  switch (frame.type) {
    case "ready": return { ...base, phase: "listening", persona: frame.persona, bufferingBeforeReady: false, audioLocality: frame.audioLocality };
    case "state": return deferListening ? base : { ...base, phase: frame.state === "idle" ? "listening" : frame.state, slow: false };
    case "transcript.provisional": return { ...base, captions: upsertCaption(base.captions, { id: frame.turnId, who: "you", text: frame.text, provisional: true }) };
    case "transcript.final": return { ...base, captions: upsertCaption(base.captions, { id: frame.turnId, who: "you", text: frame.text, provisional: false }) };
    case "response.segment": {
      const existing = base.captions.find((entry) => entry.id === frame.responseId);
      const text = existing && existing.provisional ? `${existing.text}${frame.text}` : frame.text;
      return { ...base, responseId: frame.responseId, captions: upsertCaption(base.captions, { id: frame.responseId, who: "matrix", text, provisional: !frame.final }) };
    }
    case "response.audio": return base.responseId === frame.responseId ? base : { ...base, responseId: frame.responseId };
    case "interrupted": return { ...base, responseId: null, phase: "listening" };
    case "error": return { ...base, phase: "error", bufferingBeforeReady: false, error: talkError(frame.code, frame.retryable) };
    case "ended":
      return frame.reason === "user" ? { ...INITIAL_TALK_STATE, persona: state.persona } : { ...base, phase: "ended", responseId: null, bufferingBeforeReady: false };
    case "noted": {
      const note = { noteId: frame.noteId, text: frame.text, ...(frame.detail ? { detail: frame.detail } : {}) };
      const notes = [...base.notes.filter((entry) => entry.noteId !== frame.noteId), note];
      return { ...base, notes: notes.slice(-20) };
    }
    case "action.chip": {
      const chip: TalkChip = { chipId: frame.chipId, status: frame.status, label: frame.label, ...(frame.computer ? { computer: frame.computer } : {}) };
      const chips = [...base.chips.filter((entry) => entry.chipId !== frame.chipId), chip];
      return { ...base, chips: chips.slice(-VOICE_SESSION_LIMITS.maxActionChips) };
    }
    case "confirmation.request":
      return {
        ...base, confirmationResult: null,
        confirmation: { confirmationId: frame.confirmationId, label: frame.label, destructive: frame.destructive, actionLabel: frame.actionLabel ?? "Confirm", expiresInMs: frame.expiresInMs, ...(frame.computer ? { computer: frame.computer } : {}) },
      };
    case "confirmation.resolved":
      return {
        ...base,
        // "needs_tap": a destructive action heard with low confidence keeps the card for a tap (Q6).
        confirmation: frame.outcome === "needs_tap" ? base.confirmation : base.confirmation?.confirmationId === frame.confirmationId ? null : base.confirmation,
        confirmationResult: { confirmationId: frame.confirmationId, outcome: frame.outcome, source: frame.source },
      };
    case "backpressure": case "pong":
      return base;
    default: { const unreachable: never = frame; return unreachable; }
  }
}

/** The single reducer behind the orb, the talk bar and the captions. Never mutates. */
export function reduceTalk(state: TalkState, event: TalkEvent): TalkState {
  switch (event.type) {
    case "open":
      return { ...INITIAL_TALK_STATE, open: true, phase: "connecting", turnMode: event.turnMode, persona: event.persona ?? state.persona, owner: event.owner ?? null };
    case "mic_unavailable":
      return state.open ? { ...state, micOff: true } : state;
    case "session":
      return state.open ? { ...state, sessionId: event.sessionId, epoch: event.epoch, lastSeq: 0 } : state;
    case "frame":
      return state.open ? applyFrame(state, event.frame, event.deferListening ?? false) : state;
    case "playback_idle":
      return state.phase === "speaking" ? { ...state, phase: "listening", responseId: null } : state;
    case "buffering":
      return state.open ? { ...state, bufferingBeforeReady: event.value } : state;
    case "heartbeat": {
      if (!state.open || state.phase === "ended" || state.phase === "error") return state;
      if (event.status === "ok") return state.phase === "reconnecting" || state.phase === "offline" ? { ...state, phase: "listening", error: null } : state;
      return { ...state, phase: event.status, ...(event.status === "offline" ? { error: talkError("offline") } : {}) };
    }
    case "barge-in":
      return state.responseId ? { ...state, phase: "listening", responseId: null } : state;
    case "persona":
      return { ...state, persona: event.persona };
    case "fail":
      return { ...state, open: true, phase: "error", bufferingBeforeReady: false, error: event.error };
    case "slow":
      return state.phase === "thinking" && !state.slow ? { ...state, slow: true } : state;
    case "confirmation_expired":
      // After 30 s the card falls back to the normal approval surface in the inbox.
      return state.confirmation?.confirmationId === event.confirmationId
        ? { ...state, confirmation: null, confirmationResult: { confirmationId: event.confirmationId, outcome: "expired", source: "timeout" } }
        : state;
    case "close":
      return { ...INITIAL_TALK_STATE, persona: state.persona };
    default: { const unreachable: never = event; return unreachable; }
  }
}

export function talkPhaseLabel(state: TalkState): string {
  if (state.bufferingBeforeReady || state.phase === "connecting") return "Connecting…";
  switch (state.phase) {
    case "listening": return "Listening";
    case "thinking": return state.slow ? "Still working…" : "Thinking";
    case "speaking": return "Speaking";
    case "paused": return "Paused";
    case "reconnecting": return "Reconnecting…";
    case "offline": return "Offline";
    case "ended": return "Talk ended";
    case "error": return state.error?.message ?? "Voice stopped";
    default: return "";
  }
}
