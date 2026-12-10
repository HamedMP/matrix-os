"use client";

import { Mic } from "lucide-react";
import { Button } from "../Button.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { formatShortcut } from "../studio/primitives/primitive-model.js";
import { VoiceWaveform } from "../voice/VoiceWaveform.js";
import { formatSpeechClock } from "./use-platform-speech-draft.js";
import type { ChatDictationAction, ChatDictationView } from "./chat-dictation-fixture.js";
import "./chat-dictation.css";

export { createChatDictationFixture, type ChatDictationAction, type ChatDictationView } from "./chat-dictation-fixture.js";
export { createLiveChatDictationSource } from "./live-chat-dictation.js";

const errors = {
  denied: "Microphone access is off.",
  unavailable: "Dictation is unavailable.",
  error: "Dictation stopped. Your draft is still here.",
  no_speech: "Didn't catch anything.",
};

/** Live preview inside the composer. The speech adapter supplies confirmed words separately from its latest guess. */
export function ChatDictationPill({ view, onCancel, onFinish, onAction, sourceLabel }: {
  view: ChatDictationView;
  onCancel: () => void;
  onFinish?: () => void;
  onAction?: (action: ChatDictationAction) => void;
  sourceLabel?: string;
}) {
  if (view.state === "idle") return null;
  if (view.state !== "listening" && view.state !== "finishing" && view.state !== "opening") {
    const action = view.action;
    return <div role="alert" className="st-chat-dictation-error">{errors[view.state]}
      {action && onAction && <Button tone="studio" size="sm" onClick={() => onAction(action)}>{action === "open-settings" ? "Microphone settings" : "Try again"}</Button>}
    </div>;
  }
  const listening = view.state === "listening";
  const ready = view.state === "finishing" && view.ready === true;
  const words = view.state === "opening" ? null : view;
  const status = view.state === "opening" ? "Starting dictation…" : ready ? "Dictation ready" : listening ? `Listening · ${formatSpeechClock(view.elapsedMs)}` : "Finishing…";
  return <div className="st-chat-dictation" aria-label="Dictation preview">
    <div className="st-chat-dictation-transcript ph-no-capture">{words?.confirmed}{words?.confirmed && words.partial ? " " : ""}
      <span>{words?.partial}</span>
    </div>
    <div className="st-chat-dictation-controls">
      {(listening || ready) && onFinish
        ? <IconButton className="st-chat-dictation-mic" icon={Mic} size="md" label="Finish dictation" onClick={onFinish} />
        : <span className="st-chat-dictation-mic"><Mic size={16} aria-hidden /></span>}
      <VoiceWaveform height={20} bars={18} level={listening ? view.level : 0} tone="var(--studio-status-failed)" />
      <span className="st-chat-dictation-time">{status}</span>
      <span className="st-chat-dictation-hint">{listening && <>{view.releaseHint ?? `Release ${formatShortcut("Mod+E")} to stop`} · </>}
        <button className="st-focus" type="button" aria-label="Cancel dictation" onClick={onCancel}>Esc to cancel</button>
      </span>
      {sourceLabel && <span className="st-chat-dictation-source">{sourceLabel}</span>}
    </div>
  </div>;
}
