"use client";

import { useState } from "react";
import { ArchivedChatsPage } from "@matrix-os/ui";
import { getGatewayUrl } from "@/lib/gateway";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useChatContext } from "@/stores/chat-context";
import { useWebArchiveStudio } from "./use-web-archive-studio";
import { useWebChatHistory } from "./useWebChatHistory";
import { useWebProjects } from "./web-projects";

/**
 * Figma L11.1 Archived for a Web Studio tab (WS-3 mounts it in the `__archived__` surface). Same page and client as
 * the Chat window's archive: the Web Chat's archive client through `useWebChatHistory`, the owner's projects, keyed by
 * the Chat authority and gateway. Open after a restore switches the Chat and brings its tab forward.
 */
export function WebArchivedStudioPage({ kindFilter }: { kindFilter?: "all" | "chats" }) {
  const chat = useChatContext();
  const [mountedGatewayUrl] = useState(getGatewayUrl);
  const gatewayUrl = chat?.gatewayUrl ?? mountedGatewayUrl;
  const authorityKey = chat?.authorityKey;
  const projects = useWebProjects(gatewayUrl, authorityKey ?? gatewayUrl);
  const history = useWebChatHistory({ client: chat?.archiveClient, authorityKey });
  const studio = useWebArchiveStudio((chatId) => {
    chat?.switchConversation(chatId);
    useWindowManager.getState().openWindow("Chat", "__chat__", 0);
  });
  if (!history.pageClient) return null;
  return <ArchivedChatsPage key={JSON.stringify([authorityKey, gatewayUrl])} client={history.pageClient} projects={projects.projects}
    onChanged={history.changed} refreshVersion={history.projectArchiveVersion} {...(studio ? { studio } : {})} {...(kindFilter ? { kindFilter } : {})} />;
}
