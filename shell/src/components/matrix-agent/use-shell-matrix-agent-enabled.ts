"use client";

import { useState } from "react";
import { useStudioV2VoiceEnabled } from "@matrix-os/ui/matrix-agent";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";

/** `studio_v2 && studio_v2_voice` for Web Canvas and Web Desktop. */
export function useShellMatrixAgentEnabled(): boolean {
  const [source] = useState(() => getShellFeatureFlagSource());
  return useStudioV2VoiceEnabled(source, process.env.NEXT_PUBLIC_MATRIX_FLAGS);
}
