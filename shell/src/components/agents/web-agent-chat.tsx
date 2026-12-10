"use client";

import { createContext, useCallback, useContext, useEffect, type ReactNode } from "react";
import { toast } from "sonner";
import type { ChatState } from "@/hooks/useChatState";
import { useWindowManager } from "@/hooks/useWindowManager";
import { currentDocumentSlot, consumeAgentChatHandoff, openWebAgentChat } from "@/lib/agent-terminal-open";
import { getShellMatrixClient } from "@/lib/matrix-client";

const ChatContext = createContext<((id: string) => void) | null>(null);

/** Desktop, Canvas and Studio all open the chosen conversation through their document's Chat state. */
export function AgentChatProvider({ chat, children }: { chat?: ChatState | null; children: ReactNode }) {
  const switchChat = chat?.switchConversation;
  const open = useCallback((id: string) => {
    switchChat?.(id);
    useWindowManager.getState().openWindow("Chat", "__chat__", 0);
  }, [switchChat]);
  useEffect(() => { if (switchChat) consumeAgentChatHandoff(open); }, [open, switchChat]);
  return <ChatContext.Provider value={switchChat ? open : null}>{children}</ChatContext.Provider>;
}

export function useOpenWebAgentChat() {
  const open = useContext(ChatContext);
  return (id: string, slot: string) => {
    const onError = () => { toast.error("Couldn't open that chat."); };
    if (!open) { onError(); return; }
    void openWebAgentChat(id, slot, {
      computers: getShellMatrixClient().computers, currentSlot: currentDocumentSlot(),
      navigate: path => window.location.assign(path), onError,
    }, open);
  };
}
