import { type ArchivedStudioOptions } from "@matrix-os/ui";
import { useDesktopStudioV2Chat } from "./use-desktop-studio-v2-chat";

/** Studio v2 Archived behaviour on Electron Desktop (spec 2783 B3); undefined while the flags are off. */
export function useDesktopArchiveStudio(onOpenChat?: (chatId: string) => void): ArchivedStudioOptions | undefined {
  return useDesktopStudioV2Chat() === true ? (onOpenChat ? { onOpenChat } : {}) : undefined;
}
