import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { newerChatDetail } from "@/lib/canonical-chat-content";
import type { ChatAttachmentReference, ComposerAttachment } from "@/lib/chat-attachments";
import { ChatQueueError, type QueuedChat } from "@/lib/chat-queue-delivery";
import { mobileQueryKeys } from "@/lib/requests/query-keys";
import { useLatestGetToken } from "@/lib/use-latest-get-token";

import { attachmentParts, uploadAttachments } from "./chat-attachment-uploads";
import { useActiveGateway } from "./use-active-gateway";

/** The chats of the active computer, for changing their queues. */
export function useQueuedChats() {
  const queryClient = useQueryClient();
  const getToken = useLatestGetToken();
  const { userId, computer, computerKey, gatewayUrl } = useActiveGateway();

  const queuedChat = useCallback((chatId: string): QueuedChat => {
    if (!gatewayUrl) throw new ChatQueueError("rejected");
    const queryKey = mobileQueryKeys.canonicalChatDetail(userId, computerKey, chatId);
    return {
      chatId, gatewayUrl, token: getToken,
      current: () => queryClient.getQueryData<CanonicalChatDetailResponse>(queryKey),
      show: (change) => {
        queryClient.setQueryData<CanonicalChatDetailResponse>(queryKey, (current) => current && change(current));
        void queryClient.invalidateQueries({ queryKey });
      },
      received: (snapshot) => {
        queryClient.setQueryData<CanonicalChatDetailResponse>(queryKey, (current) => newerChatDetail(current, snapshot));
      },
    };
  }, [queryClient, getToken, userId, computerKey, gatewayUrl]);

  /** Puts attachments on the computer, and resolves to the message parts that name them. */
  const putAttachments = useCallback(async (attachments: readonly ComposerAttachment[]): Promise<ChatAttachmentReference[]> => {
    if (!gatewayUrl) throw new ChatQueueError("rejected");
    const parts = attachmentParts(attachments, { gatewayUrl, userId });
    await uploadAttachments(getToken, gatewayUrl, attachments);
    return parts;
  }, [getToken, userId, gatewayUrl]);

  return {
    /** The account and computer the chats belong to, once known. */
    scope: computer ? `${userId}:${computerKey}` : null,
    queuedChat,
    putAttachments,
  };
}
