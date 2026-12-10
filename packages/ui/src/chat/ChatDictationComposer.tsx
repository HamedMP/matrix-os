"use client";

import type { ReactNode } from "react";
import { Mic } from "lucide-react";
import { IconButton } from "../studio/primitives/IconButton.js";
import { formatShortcut } from "../studio/primitives/primitive-model.js";
import { ChatDictationPill } from "../speech/chat-dictation.js";
import type { ChatDictationController } from "./use-chat-dictation.js";

/**
 * The composer's editor area with 18.2's dictation: while listening the pill takes the editor's place (the editor
 * stays mounted, so the draft and its selection survive); a failed microphone shows above the editor. Without a
 * controller the editor renders exactly as before.
 */
export function ChatDictationEditorSlot({ dictation, sourceLabel, children }: {
  dictation: ChatDictationController | null;
  sourceLabel?: string;
  children: ReactNode;
}) {
  if (!dictation) return <>{children}</>;
  return (
    <div ref={dictation.containerRef} tabIndex={-1} data-slot="chat-dictation" className="outline-none" {...dictation.keyboard}>
      {dictation.view.state === "idle" ? null : (
        // While listening the card pads the pill so Send ends its row (`sendInline`, chat-composer.css).
        <div className={dictation.active ? undefined : "px-4 pb-1 pt-3"}>
          <ChatDictationPill view={dictation.view} onCancel={dictation.cancel} onFinish={dictation.finish}
            {...(dictation.onAction ? { onAction: dictation.onAction } : {})} {...(sourceLabel ? { sourceLabel } : {})} />
        </div>
      )}
      <div hidden={dictation.active}>{children}</div>
    </div>
  );
}

/** The idle mic before Send: hold to talk, or tap (or Enter) to listen until Finish. */
export function ChatDictationMicButton({ dictation, disabled = false }: { dictation: ChatDictationController; disabled?: boolean }) {
  return <IconButton label="Start dictation" title={`Dictate (hold ${formatShortcut("Mod+E")})`} icon={Mic} size="md"
    disabled={disabled} {...dictation.mic} />;
}
