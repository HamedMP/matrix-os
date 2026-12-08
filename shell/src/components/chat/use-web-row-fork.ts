"use client";

import { useState } from "react";
import { forkErrorCopy, useStudioV2Chat } from "@matrix-os/ui";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { webWs5ChatClient } from "./web-ws5-chat-client";

/**
 * Row menu Fork (L10.1, WS-5 B2): forks the whole chat through its latest reply and opens the fork. `fork` is null
 * (item hidden) when the flags are off, the chat is not canonical, or the host cannot open chats; a failure shows
 * allowlisted copy beside the row.
 */
export function useWebRowFork(chatId: string, onOpenChat?: (chatId: string) => void): { fork: (() => void) | null; error: string | null } {
  const [flagSource] = useState(() => getShellFeatureFlagSource());
  const enabled = useStudioV2Chat(flagSource) === true;
  const [error, setError] = useState<string | null>(null);
  if (!enabled || !onOpenChat || !chatId.startsWith("chat_")) return { fork: null, error: null };
  return {
    error,
    fork: () => {
      setError(null);
      const clientRequestId = `req_fork_${globalThis.crypto.randomUUID().replaceAll("-", "")}`;
      void webWs5ChatClient().fork(chatId, { clientRequestId }).then((result) => onOpenChat(result.record.chat.id)).catch((cause: unknown) => {
        console.warn("[chat] Row fork failed:", cause instanceof Error ? cause.name : "UnknownError");
        setError(forkErrorCopy(cause));
      });
    },
  };
}
