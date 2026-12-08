import { useState } from "react";
import { parseStudioFlagList, useStudioV2Chat } from "@matrix-os/ui";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

// swarm-stub: client.flags.get from WS-2 replaces PostHog + the local MATRIX_FLAGS list.
const LOCAL_FLAGS = parseStudioFlagList((import.meta.env as Record<string, string | undefined>).VITE_MATRIX_FLAGS);

/** `studio_v2` && `studio_v2_chat` on Electron Desktop: MATRIX_FLAGS list, then PostHog, else off. */
export function useDesktopStudioV2Chat(): boolean | null {
  const [source] = useState(createDesktopFeatureFlagSource);
  return useStudioV2Chat(source, LOCAL_FLAGS);
}
