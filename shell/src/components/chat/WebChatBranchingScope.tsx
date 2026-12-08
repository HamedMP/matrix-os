"use client";

import { useState, type ReactNode } from "react";
import { createMemoryClient, MemoryRememberedNotices, useChatBranching, useChatMemoryRememberedTick, useStudioV2Chat } from "@matrix-os/ui";
import { listenForWebMemoryRemembered } from "./web-memory-remembered";
import { getGatewayUrl } from "@/lib/gateway";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { webWs5ChatClient, webWs5Request } from "./web-ws5-chat-client";
import { WebChatBranchingContext } from "./web-chat-branching-context";

/**
 * Holds fork/rewind state for the open Web chat (WS-5 A1/A2). Renders a `display: contents` wrapper, so it never
 * changes layout. Without the flags, or without a canonical chat, it provides nothing and actions stay hidden.
 */
export function WebChatBranchingScope({ chatId, refreshKey = 0, children }: { chatId: string | null | undefined; refreshKey?: number | string; children: ReactNode }) {
  const [flagSource] = useState(() => getShellFeatureFlagSource());
  const enabled = useStudioV2Chat(flagSource) === true && Boolean(chatId?.startsWith("chat_"));
  const branching = useChatBranching({ client: enabled ? webWs5ChatClient() : null, chatId: enabled ? chatId! : null, transcriptKey: refreshKey });
  const [memoryClient] = useState(() => createMemoryClient(webWs5Request()));
  const remembered = useChatMemoryRememberedTick(enabled ? listenForWebMemoryRemembered : null, enabled ? chatId! : null);
  return (
    <WebChatBranchingContext.Provider value={enabled ? { ...branching, chatId: chatId! } : null}>
      <div className="contents">
        {children}
        <MemoryRememberedNotices client={enabled ? memoryClient : null} chatId={enabled ? chatId! : null} refreshKey={`${refreshKey}:${remembered}`}
          onOpenMemory={() => { window.open(`${getGatewayUrl()}/memory`, "_blank", "noopener"); }} />
      </div>
    </WebChatBranchingContext.Provider>
  );
}
