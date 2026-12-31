"use client";

import { createVoiceFlagStore, useVoiceFlagStore } from "@matrix-os/ui/matrix-agent";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";

// One subscription for every Web voice surface (host, top bar, Settings, talk, mobile).
let voiceFlags: ReturnType<typeof createVoiceFlagStore> | null = null;
function store() {
  voiceFlags ??= createVoiceFlagStore(getShellFeatureFlagSource(), process.env.NEXT_PUBLIC_MATRIX_FLAGS);
  return voiceFlags;
}

/** `studio_v2_voice` (and `studio_v2`) for Web Canvas, Web Desktop and Web Mobile. */
export function useShellMatrixAgentEnabled(): boolean {
  return useVoiceFlagStore(store()).voice;
}
