"use client";

import { useState } from "react";
import { useStudioV2Chat, type ArchivedStudioOptions } from "@matrix-os/ui";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";

/** Studio v2 Archived behaviour on Web (spec 2783 B3); undefined keeps the shipped page while the flags are off. */
export function useWebArchiveStudio(onOpenChat: (chatId: string) => void): ArchivedStudioOptions | undefined {
  const [flagSource] = useState(() => getShellFeatureFlagSource());
  return useStudioV2Chat(flagSource) === true ? { onOpenChat } : undefined;
}
