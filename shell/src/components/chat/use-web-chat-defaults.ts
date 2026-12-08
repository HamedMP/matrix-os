"use client";

import { useState } from "react";
import { createChatDefaultsClient, useChatDefaults } from "@matrix-os/ui";
import type { ChatDefaults } from "@matrix-os/contracts";
import { webWs5Request } from "./web-ws5-chat-client";
import { useWebStudioV2Chat } from "./use-web-studio-v2-chat";

/**
 * The owner's Chat defaults on Web Desktop and Web Canvas, per authority; null when `studio_v2_chat` is off or on error.
 * `draftKey` names the new-Chat draft on screen (null in a conversation); a fresh draft re-reads the owner's record.
 */
export function useWebChatDefaults(scopeKey = "", draftKey: string | null = null): ChatDefaults | null {
  const enabled = useWebStudioV2Chat() === true;
  const [client] = useState(() => createChatDefaultsClient(webWs5Request()));
  return useChatDefaults(client, enabled, scopeKey, draftKey);
}
