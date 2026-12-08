"use client";

import { useState } from "react";
import { forkErrorCopy, useStudioV2Chat, wholeChatForkRequestId, wholeChatForkSettled } from "@matrix-os/ui";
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
      const clientRequestId = wholeChatForkRequestId(chatId);
      void webWs5ChatClient().fork(chatId, { clientRequestId }).then((result) => {
        wholeChatForkSettled(chatId);
        onOpenChat(result.record.chat.id);
      }).catch((cause: unknown) => {
        console.warn("[chat] Row fork failed:", cause instanceof Error ? cause.name : "UnknownError");
        setError(forkErrorCopy(cause));
      });
    },
  };
}

/**
 * "Fork with another model" recovery for a provider-locked chat (spec 2783 R1): forks the whole chat and opens the
 * fork, which has no provider binding yet, so the owner can pick any model there. Undefined (action hidden, New chat
 * remains) when the flags are off or the chat is not canonical. A failure rejects so the notice keeps its action.
 */
export function useWebRecoveryFork(chatId: string | null | undefined, onOpenChat: ((chatId: string) => void) | undefined): (() => Promise<void>) | undefined {
  const [flagSource] = useState(() => getShellFeatureFlagSource());
  const enabled = useStudioV2Chat(flagSource) === true;
  if (!enabled || !onOpenChat || !chatId?.startsWith("chat_")) return undefined;
  return async () => {
    const result = await webWs5ChatClient().fork(chatId, { clientRequestId: wholeChatForkRequestId(chatId) });
    wholeChatForkSettled(chatId);
    onOpenChat(result.record.chat.id);
  };
}
