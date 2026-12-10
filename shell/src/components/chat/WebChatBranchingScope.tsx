"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BtwSheet, createMemoryClient, MemoryRememberedNotices, ReplyChip, useBtwSideChat, useChatBranching, useChatMemoryRememberedTick } from "@matrix-os/ui";
import { listenForWebMemoryRemembered } from "./web-memory-remembered";
import { setWebReplyTarget, useWebReplyTarget } from "./web-reply-target";
import { listenForBtw } from "./web-btw-requests";
import { getGatewayUrl } from "@/lib/gateway";
import { webWs5ChatClient, webWs5Request } from "./web-ws5-chat-client";
import { WebChatBranchingContext } from "./web-chat-branching-context";
import { useWebStudioV2Chat } from "@/components/chat/use-web-studio-v2-chat";

/**
 * Holds fork/rewind state for the open Web chat (WS-5 A1/A2). Renders a `display: contents` wrapper, so it never
 * changes layout. Without the flags, or without a canonical chat, it provides nothing and actions stay hidden. The side
 * chat (/btw, Fork side chat) renders into `sideDock`, the column's right-hand dock, so it sits beside the transcript.
 */
export function WebChatBranchingScope({ chatId, refreshKey = 0, onSendToMain, sideDock, children }: {
  chatId: string | null | undefined; refreshKey?: number | string; onSendToMain?: (text: string) => void;
  /** Figma 5.12: the full-height right dock beside the transcript; without one the panel renders in place. */
  sideDock?: HTMLElement | null;
  children: ReactNode;
}) {
  const enabled = useWebStudioV2Chat() === true && Boolean(chatId?.startsWith("chat_"));
  const branching = useChatBranching({ client: enabled ? webWs5ChatClient() : null, chatId: enabled ? chatId! : null, transcriptKey: refreshKey });
  const [memoryClient] = useState(() => createMemoryClient(webWs5Request()));
  const btw = useBtwSideChat(enabled ? webWs5ChatClient() : null, enabled ? chatId! : null);
  const askBtw = btw.ask;
  const replyTarget = useWebReplyTarget(enabled ? chatId : null);
  const remembered = useChatMemoryRememberedTick(enabled ? listenForWebMemoryRemembered : null, enabled ? chatId! : null);
  // Subscribing to the composer's /btw requests for this chat is an external-store subscription.
  useEffect(() => (enabled && chatId ? listenForBtw(chatId, (question) => { void askBtw(question); }) : undefined), [askBtw, chatId, enabled]);
  const sidePanel = enabled ? <BtwSheet open={btw.open} asking={btw.asking} error={btw.error} onRetry={btw.retry} revision={btw.revision} chatId={chatId!}
    client={btw.panelClient} onClose={btw.close} onSendToMain={(text) => onSendToMain?.(text)} /> : null;
  return (
    <WebChatBranchingContext.Provider value={enabled ? { ...branching, chatId: chatId!, askSide: (messageId: string) => { void askBtw("", messageId); } } : null}>
      <div className="contents">
        {children}
        <MemoryRememberedNotices client={enabled ? memoryClient : null} chatId={enabled ? chatId! : null} refreshKey={`${refreshKey}:${remembered}`}
          onOpenMemory={() => { window.open(`${getGatewayUrl()}/memory`, "_blank", "noopener"); }} />
        {enabled && replyTarget ? <ReplyChip label={replyTarget.label} onClear={() => setWebReplyTarget(chatId!, null)} /> : null}
        {sidePanel && sideDock ? createPortal(sidePanel, sideDock) : sidePanel}
      </div>
    </WebChatBranchingContext.Provider>
  );
}
