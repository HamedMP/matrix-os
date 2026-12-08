import { useState } from "react";
import { useStudioV2Chat, type ArchivedStudioOptions } from "@matrix-os/ui";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

/** Studio v2 Archived behaviour on Electron Desktop (spec 2783 B3); undefined while the flags are off. */
export function useDesktopArchiveStudio(onOpenChat?: (chatId: string) => void): ArchivedStudioOptions | undefined {
  const [flagSource] = useState(createDesktopFeatureFlagSource);
  return useStudioV2Chat(flagSource) === true ? (onOpenChat ? { onOpenChat } : {}) : undefined;
}
