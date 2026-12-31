"use client";

import { useCallback } from "react";
import { Mic, MicOff, Pause, Play, X } from "lucide-react";
import { VOICE_PERSONAS, type VoicePersonaId } from "@matrix-os/contracts/voice-session";
import { RabbitGlyph } from "../matrix-agent/RabbitGlyph.js";
import { talkPhaseLabel, type TalkCaption } from "./talk-model.js";
import { useTalk } from "./talk-store.js";
import { useTalkLevels } from "./talk-levels.js";
import type { TalkController } from "./talk-controller.js";
import { ActionChips, ConfirmationCard } from "./ActionCard.js";
import { Choice } from "../voice-settings/controls.js";
import { talkStore, type TalkStore } from "./talk-store.js";

const BARS = 9;

function Waveform({ store }: { store: TalkStore }) {
  const levels = useTalkLevels();
  const phase = useTalk((state) => state.phase, store);
  const level = phase === "speaking" ? levels.output : phase === "listening" ? levels.input : 0;
  return <span aria-hidden="true" className="matrix-talk-wave" data-phase={phase}>
    {Array.from({ length: BARS }, (_, index) => {
      const shape = 0.35 + 0.65 * Math.abs(Math.sin((index + 1) * 1.7));
      return <span key={index} style={{ height: `${Math.round(4 + Math.min(1, level * 6) * shape * 16)}px` }} />;
    })}
  </span>;
}

function Captions({ captions, interruptHint }: { captions: readonly TalkCaption[]; interruptHint: boolean }) {
  if (captions.length === 0) return null;
  return <section className="matrix-talk-captions" aria-label="Captions" aria-live="polite">
    <ol>
      {captions.slice(-6).map((caption) => (
        <li key={caption.id} data-who={caption.who} data-provisional={caption.provisional || undefined}>
          <span className="matrix-talk-who">{caption.who === "you" ? "You" : "Matrix"}</span>
          <p>{caption.text}</p>
        </li>
      ))}
    </ol>
    {interruptHint ? <p className="matrix-talk-hint"><Mic size={11} aria-hidden="true" />Speak any time to interrupt</p> : null}
  </section>;
}

/**
 * Talk mode (Figma 24.1, 24.2): the orb, the state, the voice picker, Pause and close,
 * with live captions of both sides above it.
 */
export function TalkBar({ controller, zIndex, interruptBySpeaking = true, captions: showCaptions = true, onPersonaChange, voiceNotice, store = talkStore, inline = false, showVoicePicker = true }: {
  controller: TalkController; zIndex: number; interruptBySpeaking?: boolean;
  /** The talk store this bar reads; another surface (Discover) passes its own. */
  store?: TalkStore;
  /** Laid out in its host's flow instead of fixed at the bottom of the window. */
  inline?: boolean;
  showVoicePicker?: boolean;
  /** Settings · Voice "Captions". */
  captions?: boolean;
  /** Saves the pick as a preference; it applies from the next session's first reply. */
  onPersonaChange?: (persona: VoicePersonaId) => void;
  /** Shown when the voice pick could not be saved, with a retry. */
  voiceNotice?: { message: string; retry: () => void } | null;
}) {
  const open = useTalk((state) => state.open, store);
  const phase = useTalk((state) => state.phase, store);
  const captions = useTalk((state) => state.captions, store);
  const persona = useTalk((state) => state.persona, store);
  const label = useTalk(talkPhaseLabel, store);
  const error = useTalk((state) => state.error, store);
  const chips = useTalk((state) => state.chips, store);
  const confirmation = useTalk((state) => state.confirmation, store);
  const confirmationResult = useTalk((state) => state.confirmationResult, store);
  const expire = useCallback((confirmationId: string) => store.dispatch({ type: "confirmation_expired", confirmationId }), [store]);
  if (!open) return null;
  const paused = phase === "paused";
  const failed = phase === "error" || phase === "ended";
  const layout = inline ? { className: "matrix-talk matrix-talk-inline ph-no-capture" } : { className: "matrix-talk ph-no-capture", style: { zIndex } };
  return <div {...layout} data-testid="talk-bar">
    {showCaptions ? <Captions captions={captions} interruptHint={interruptBySpeaking && !failed && !confirmation} /> : null}
    <ActionChips chips={chips} />
    <ConfirmationCard confirmation={confirmation} result={confirmationResult} onAnswer={controller.answerConfirmation} onExpire={expire} />
    <div className="matrix-talk-bar" role="group" aria-label="Talk to Matrix">
      <span className="matrix-talk-orb" data-state={phase} aria-hidden="true"><RabbitGlyph size={16} /></span>
      {failed ? <MicOff size={15} aria-hidden="true" /> : <Waveform store={store} />}
      <span className="matrix-talk-state" role="status" data-state={phase}>{label}</span>
      {failed && error?.retryable ? <button type="button" className="matrix-talk-chip" onClick={() => { void controller.start(undefined, persona); }}>Try again</button> : null}
      {showVoicePicker ? <VoicePicker controller={controller} persona={persona} onPersonaChange={onPersonaChange} /> : null}
      {voiceNotice ? <button type="button" className="matrix-talk-notice" onClick={voiceNotice.retry}>{voiceNotice.message}</button> : null}
      {failed ? null : <PauseButton controller={controller} paused={paused} />}
      <button type="button" className="matrix-talk-icon" aria-label="End talk" onClick={() => { void controller.stop(); }}><X size={14} aria-hidden="true" /></button>
    </div>
  </div>;
}

const PERSONA_OPTIONS = VOICE_PERSONAS.map((option) => ({ value: option.id, label: option.label }));

function VoicePicker({ controller, persona, onPersonaChange }: { controller: TalkController; persona: VoicePersonaId; onPersonaChange?: (persona: VoicePersonaId) => void }) {
  return <span className="matrix-talk-chip">
    <span aria-hidden="true">Voice:</span>
    <Choice label="Voice" value={persona} onChange={(next: VoicePersonaId) => { controller.setPersona(next); onPersonaChange?.(next); }} options={PERSONA_OPTIONS} />
  </span>;
}

function PauseButton({ controller, paused }: { controller: TalkController; paused: boolean }) {
  return <button type="button" className="matrix-talk-icon" aria-label={paused ? "Resume" : "Pause"} onClick={() => { void (paused ? controller.resume() : controller.pause()); }}>
    {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
  </button>;
}

/** The titlebar mic beside the rabbit (Q11): click starts or ends talk; long-press holds to talk. */
export function TalkButton({ controller, onPrefetch }: { controller: TalkController; onPrefetch?: () => void }) {
  const open = useTalk((state) => state.open);
  return <button type="button" aria-label={open ? "End talk" : "Talk to Matrix"} aria-pressed={open} title="Talk to Matrix (⌘⇧Space)"
    className="matrix-agent-mark no-drag relative flex size-7 shrink-0 items-center justify-center rounded-md outline-none transition-colors hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-current"
    onPointerEnter={onPrefetch} onFocus={onPrefetch}
    onPointerDown={(event) => { if (event.button === 0) { event.preventDefault(); void controller.press(); } }}
    onPointerUp={() => controller.release()} onPointerLeave={() => controller.release()}
    onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); if (!event.repeat) void controller.press(); } }}
    onKeyUp={(event) => { if (event.key === "Enter" || event.key === " ") controller.release(); }}
    // A hold must end even when its key-up lands elsewhere (Tab away mid-hold, a cancelled touch).
    onBlur={() => controller.release()} onPointerCancel={() => controller.release()}
    // Screen readers activate with a bare click (detail 0): a tap. Pointer and key paths handled theirs already.
    onClick={(event) => { if (event.detail === 0) { void controller.press(); controller.release(); } }}>
    <Mic size={14} aria-hidden="true" />
  </button>;
}
