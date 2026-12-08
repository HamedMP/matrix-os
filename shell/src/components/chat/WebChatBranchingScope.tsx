"use client";

import { useState, type ReactNode } from "react";
import { useChatBranching, useStudioV2Chat } from "@matrix-os/ui";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { webWs5ChatClient } from "./web-ws5-chat-client";
import { WebChatBranchingContext } from "./web-chat-branching-context";

/**
 * Holds fork/rewind state for the open Web chat (WS-5 A1/A2). Renders a `display: contents` wrapper, so it never
 * changes layout. Without the flags, or without a canonical chat, it provides nothing and actions stay hidden.
 */
export function WebChatBranchingScope({ chatId, transcriptKey, children }: { chatId: string | null | undefined; transcriptKey?: number | string; children: ReactNode }) {
  const [flagSource] = useState(() => getShellFeatureFlagSource());
  const enabled = useStudioV2Chat(flagSource) === true && Boolean(chatId?.startsWith("chat_"));
  const branching = useChatBranching({ client: enabled ? webWs5ChatClient() : null, chatId: enabled ? chatId! : null, ...(transcriptKey !== undefined ? { transcriptKey } : {}) });
  return (
    <WebChatBranchingContext.Provider value={enabled ? { ...branching, chatId: chatId! } : null}>
      <div className="contents">{children}</div>
    </WebChatBranchingContext.Provider>
  );
}
