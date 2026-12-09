import { useState, type RefObject } from "react";
import { createChatDictationFixture, STUDIO_V2_VOICE_FLAG, useChatDictation, type ChatDictationController } from "@matrix-os/ui/chat/dictation";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";
import type { ComposerPromptEditorHandle } from "./ComposerPromptEditor";

/**
 * Figma 18.2 in the Electron Studio Chat composer, behind `studio_v2_chat` (`studioChat`) and `studio_v2_voice`.
 * The source is WS-14's fixture until the live R10 dictation port lands; null keeps today's mic.
 */
export function useDesktopChatDictation({ studioChat, disabled, editorRef }: {
  studioChat: boolean;
  disabled: boolean;
  editorRef: RefObject<ComposerPromptEditorHandle | null>;
}): ChatDictationController | null {
  const isFlagOn = useDesktopFlagLookup();
  const [source] = useState(() => createChatDictationFixture());
  return useChatDictation({
    enabled: studioChat && isFlagOn(STUDIO_V2_VOICE_FLAG),
    disabled,
    source,
    draft: {
      capture: () => editorRef.current?.captureSelection() ?? null,
      insert: (saved, text) => editorRef.current?.replaceSelection(saved, text) ?? saved,
      restore: (saved) => editorRef.current?.restoreSelection(saved),
    },
  });
}
