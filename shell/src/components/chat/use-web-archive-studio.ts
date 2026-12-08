"use client";

import { type ArchivedStudioOptions } from "@matrix-os/ui";
import { useWebStudioV2Chat } from "@/components/chat/use-web-studio-v2-chat";

/** Studio v2 Archived behaviour on Web (spec 2783 B3); undefined keeps the shipped page while the flags are off. */
export function useWebArchiveStudio(onOpenChat: (chatId: string) => void): ArchivedStudioOptions | undefined {
  return useWebStudioV2Chat() === true ? { onOpenChat } : undefined;
}
