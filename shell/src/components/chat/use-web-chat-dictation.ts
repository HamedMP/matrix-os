"use client";

import { useState, type RefObject } from "react";
import { createChatDictationFixture, STUDIO_V2_VOICE_FLAG, useChatDictation, useTextareaDictationPort, type ChatDictationController } from "@matrix-os/ui/chat/dictation";
import { useShellFlagLookup } from "../studio/use-shell-studio-flags";
import { useWebStudioV2Chat } from "./use-web-studio-v2-chat";

/**
 * Figma 18.2 in the Web Studio Chat composer, behind `studio_v2_chat` and `studio_v2_voice`. The source is WS-14's
 * fixture until the live R10 dictation port lands; null keeps today's mic.
 */
export function useWebChatDictation({ studio, disabled, textareaRef, write }: {
  studio: boolean;
  disabled: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  write: (text: string, caret: number) => void;
}): ChatDictationController | null {
  const studioChat = useWebStudioV2Chat() === true;
  const isFlagOn = useShellFlagLookup();
  const [source] = useState(() => createChatDictationFixture());
  const draft = useTextareaDictationPort(textareaRef, write);
  return useChatDictation({ enabled: studio && studioChat && isFlagOn(STUDIO_V2_VOICE_FLAG), disabled, source, draft });
}
