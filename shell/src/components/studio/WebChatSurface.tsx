"use client";

import type { ChatState } from "@/hooks/useChatState";
import { WebChatTabSurface } from "@/components/chat/WebChatTabSurface";
import { useWebStudioV2Chat } from "@/components/chat/use-web-studio-v2-chat";
import { WebStudioChatChrome } from "./WebStudioChatChrome";

/**
 * The Chat in a Web Studio tab (D38, Figma 3b.2): WS-5's WebChatTabSurface inside the one Studio subheader.
 * With `studio_v2_chat` off or still loading the surface is today's Chat with its own header, so the host adds
 * no subheader; the tree stays the same so the flag settling never remounts the Chat.
 */
export function WebChatSurface({ chat, active, visible, computerLabel, windowId }: {
  chat: ChatState;
  active: boolean;
  visible: boolean;
  computerLabel?: string;
  windowId: string;
}) {
  const studio = useWebStudioV2Chat() === true;
  return (
    <WebStudioChatChrome enabled={studio} chatId={chat.sessionId}>
      <WebChatTabSurface chat={chat} active={active} visible={visible} computerLabel={computerLabel} agentCreationWindowId={windowId} />
    </WebStudioChatChrome>
  );
}
