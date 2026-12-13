"use client";

import { useEffect, useRef } from "react";
import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { Message, MessageContent } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { ToolCallGroup } from "@/components/ToolCallGroup";
import type { ChatState } from "@/hooks/useChatState";
import { groupMessages } from "@/lib/chat";
import { projectCanonicalTranscript } from "@/lib/canonical-chat-terminal-notices";

export function WebBoundChatConversation({ conversation, refresh, close, active }: {
  conversation: NonNullable<ChatState["boundConversation"]>;
  refresh: NonNullable<ChatState["refreshBoundConversation"]>;
  close: NonNullable<ChatState["closeBoundConversation"]>;
  active: boolean;
}) {
  const { key, detail, canRefresh } = conversation;
  const lifetime = useRef<object | null>(null);
  useEffect(() => {
    const mounted = {};
    lifetime.current = mounted;
    return () => queueMicrotask(() => {
      if (lifetime.current === mounted) close(key);
    });
  }, [close, key]);

  const running = Boolean(detail?.record.activeRun);
  useEffect(() => {
    if (!active || !canRefresh) return;
    const timer = window.setInterval(() => { void refresh(); }, running ? 2_000 : 15_000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [active, canRefresh, refresh, running]);

  const groups = detail ? groupMessages(projectCanonicalTranscript(detail)) : [];
  return (
    <section className="ph-no-capture flex h-full min-h-0 flex-col" aria-label="Chat transcript">
      <header className="flex items-center justify-between gap-3 border-b px-4 py-2">
        <h2 className="truncate text-sm font-medium">{detail?.record.chat.title ?? "Chat"}</h2>
        {canRefresh && <Button variant="ghost" size="sm" onClick={() => void refresh()}>Refresh</Button>}
      </header>
      {!detail ? <p role="status" className="p-4 text-sm text-muted-foreground">Chat is unavailable on this computer.</p> : (
        <Conversation>
          <ConversationContent className="mx-auto w-full max-w-[720px] gap-5 py-5">
            {groups.length === 0 && <p className="text-sm text-muted-foreground">No messages yet.</p>}
            {groups.map(group => group.type === "tool_group" ? (
              <ToolCallGroup key={group.messages[0]?.id} tools={group.messages} />
            ) : (
              <Message key={group.message.id} from={group.message.role}>
                <MessageContent className="whitespace-pre-wrap break-words">{group.message.content}</MessageContent>
              </Message>
            ))}
          </ConversationContent>
          <ConversationScrollButton />
        </Conversation>
      )}
    </section>
  );
}
