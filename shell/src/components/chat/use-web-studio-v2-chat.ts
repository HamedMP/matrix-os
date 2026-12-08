"use client";

import { useState } from "react";
import { parseStudioFlagList, useStudioV2Chat } from "@matrix-os/ui";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";

// swarm-stub: client.flags.get from WS-2 replaces PostHog + the local MATRIX_FLAGS list.
const LOCAL_FLAGS = parseStudioFlagList(process.env.NEXT_PUBLIC_MATRIX_FLAGS);

/** `studio_v2` && `studio_v2_chat` on Web: MATRIX_FLAGS list, then PostHog, else off. */
export function useWebStudioV2Chat(): boolean | null {
  const [source] = useState(() => getShellFeatureFlagSource());
  return useStudioV2Chat(source, LOCAL_FLAGS);
}
