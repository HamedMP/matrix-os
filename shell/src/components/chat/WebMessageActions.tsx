"use client";

import { useState } from "react";
import { MessageActionBar, useChatBranching, useStudioV2Chat } from "@matrix-os/ui";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { webWs5ChatClient } from "./web-ws5-chat-client";

/**
 * Web Desktop / Web Canvas message action bar (34.12, WS-5 A1). Revealed on hover or focus with opacity in
 * reserved space, so it never shifts the transcript. Hidden unless `studio_v2` && `studio_v2_chat`.
 */
export function WebMessageActions({ chatId, messageId, onOpenChat }: { chatId: string; messageId: string; onOpenChat(chatId: string): void }) {
  const [flagSource] = useState(() => getShellFeatureFlagSource());
  const enabled = useStudioV2Chat(flagSource);
  const branching = useChatBranching({ client: enabled === true ? webWs5ChatClient() : null, chatId });
  if (enabled !== true || !messageId.startsWith("msg_") || !chatId.startsWith("chat_")) return null;
  return (
    <div className="mt-1 opacity-0 transition-opacity duration-150 group-hover/ws5msg:opacity-100 focus-within:opacity-100 motion-reduce:transition-none">
      <MessageActionBar
        busy={branching.busyMessageId === messageId ? "fork" : null}
        error={branching.errorFor(messageId)}
        onFork={() => { void branching.fork(messageId).then((result) => { if (result) onOpenChat(result.record.chat.id); }); }}
      />
    </div>
  );
}
