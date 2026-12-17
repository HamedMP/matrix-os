"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { VOICE_SESSION_LIMITS } from "@matrix-os/contracts/voice-session";
import { Input } from "../Input.js";
import { Button } from "../Button.js";
import { createReplyPlayback, startMicCapture } from "./audio-io.js";
import { createTalkController, type TalkAudio, type VoiceTransport } from "./talk-controller.js";
import { createTalkStore } from "./talk-store.js";
import { setTalkLevels } from "./talk-levels.js";
import { TalkBar } from "./TalkBar.js";
import { NotedChips } from "./NotedChips.js";
import { useTalk } from "./talk-store.js";

/** What Discover hands its registered voice surface (WS-12 `registerDiscoveryVoiceSurface`). */
export interface TicketedTalkOpen { voiceSessionId: string; ticket: string; wsPath: string; epoch: number; question?: string }

/**
 * Joins a voice session a server-side service already opened (WS-12 interviews):
 * its own store and controller, an inline talk bar, `onConnected` at ready and
 * `onClose` once when the person stops or the session ends or fails.
 */
const BROWSER_AUDIO: TalkAudio = { startMic: startMicCapture, createPlayback: createReplyPlayback };

export function TicketedTalkSurface({ open, onConnected, onClose, transport, surface, audio = BROWSER_AUDIO }: {
  open: TicketedTalkOpen;
  onConnected(): void;
  /** `unsentAnswer`: a typed answer the gateway had not accepted yet, so the host can offer it again. */
  onClose(reason: "stopped" | "ended" | "failed", detail?: { unsentAnswer: string }): void;
  transport: VoiceTransport;
  surface: "web_desktop" | "web_canvas" | "web_mobile" | "electron_desktop";
  audio?: TalkAudio;
}) {
  const [store] = useState(createTalkStore);
  const [controller] = useState(() => createTalkController({
    transport, store, surface, onLevels: setTalkLevels, audio,
  }));
  const callbacks = useRef({ onConnected, onClose });
  useEffect(() => { callbacks.current = { onConnected, onClose }; }, [onConnected, onClose]);
  const closed = useRef(false);
  // The typed answer stays until the gateway echoes it as the respondent's final transcript.
  const [answer, setAnswer] = useState("");
  const pending = useRef<string | null>(null);

  useEffect(() => {
    let connected = false;
    const finish = (reason: "stopped" | "ended" | "failed") => {
      if (closed.current) return;
      closed.current = true;
      const unsent = pending.current;
      if (unsent) callbacks.current.onClose(reason, { unsentAnswer: unsent });
      else callbacks.current.onClose(reason);
    };
    const unsubscribe = store.subscribe(() => {
      const state = store.getState();
      const sent = pending.current;
      if (sent && state.captions.some((caption) => caption.who === "you" && !caption.provisional && caption.text === sent)) {
        pending.current = null;
        setAnswer((current) => (current.trim() === sent ? "" : current));
      }
      // Only the accepted `ready` frame sets audioLocality; an adapter's early "listening" state does not,
      // and the host's first say() only works after ready.
      if (!connected && state.audioLocality !== null && state.phase !== "error" && state.phase !== "ended") { connected = true; callbacks.current.onConnected(); }
      if (state.phase === "error") finish("failed");
      else if (state.phase === "ended") finish("ended");
    });
    void controller.attach({ sessionId: open.voiceSessionId, ticket: open.ticket, wsPath: open.wsPath, epoch: open.epoch });
    return () => {
      unsubscribe();
      void controller.stop().finally(() => controller.dispose());
    };
  }, [controller, open.epoch, open.ticket, open.voiceSessionId, open.wsPath, store]);

  const notes = useTalk((state) => state.notes, store);
  const micOff = useTalk((state) => state.micOff, store);
  // The accepted `ready` frame sets audioLocality; typed answers wait for it.
  const ready = useTalk((state) => state.audioLocality !== null && state.phase !== "error" && state.phase !== "ended", store);
  const stop = () => { void controller.stop(); if (!closed.current) { closed.current = true; callbacks.current.onClose("stopped"); } };
  return <div className="matrix-talk-ticketed ph-no-capture">
    {open.question ? <p className="matrix-talk-question">{open.question}</p> : null}
    <NotedChips notes={notes} />
    {micOff ? <TypedAnswer value={answer} onChange={setAnswer} ready={ready}
      send={(text) => { const sent = controller.sendText(text); if (sent) pending.current = text.trim(); return sent; }} /> : null}
    <TalkBar controller={{ ...controller, stop: async () => stop() }} zIndex={0} store={store} inline showVoicePicker={false} />
  </div>;
}

/** The type-instead fallback when the microphone could not open; answers go as text_input. */
function TypedAnswer({ value: text, onChange: setText, send, ready }: { value: string; onChange(text: string): void; send(text: string): boolean; ready: boolean }) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || !text.trim()) return;
    // The text stays until the gateway accepts it (cleared by the surface on the echo).
    send(text);
  };
  return <form className="matrix-talk-typed" onSubmit={submit}>
    <p className="matrix-talk-hint">Microphone is off. Type your answer instead.</p>
    <Input aria-label="Type your answer" value={text} onChange={(event) => setText(event.target.value)} maxLength={VOICE_SESSION_LIMITS.maxTextInputChars} />
    <Button type="submit" disabled={!ready || !text.trim()} aria-label="Send answer">Send</Button>
  </form>;
}
