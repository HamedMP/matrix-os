"use client";

import { useState } from "react";
import { useStudioV2Chat } from "@matrix-os/ui";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { webWs5ChatClient } from "./web-ws5-chat-client";

/**
 * Row menu Fork (L10.1, WS-5 B2): forks the whole chat through its latest reply and opens the fork. Null (item hidden)
 * when the flags are off, the chat is not canonical, or the host cannot open chats.
 */
export function useWebRowFork(chatId: string, onOpenChat?: (chatId: string) => void): (() => void) | null {
  const [flagSource] = useState(() => getShellFeatureFlagSource());
  const enabled = useStudioV2Chat(flagSource) === true;
  if (!enabled || !onOpenChat || !chatId.startsWith("chat_")) return null;
  return () => {
    const clientRequestId = `req_fork_${globalThis.crypto.randomUUID().replaceAll("-", "")}`;
    void webWs5ChatClient().fork(chatId, { clientRequestId }).then((result) => onOpenChat(result.record.chat.id)).catch((cause: unknown) => {
      console.warn("[chat] Row fork failed:", cause instanceof Error ? cause.name : "UnknownError");
    });
  };
}
