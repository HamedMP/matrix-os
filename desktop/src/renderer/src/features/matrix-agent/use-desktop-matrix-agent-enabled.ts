import { createVoiceFlagStore, useVoiceFlagStore } from "@matrix-os/ui/matrix-agent";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

// One subscription for every Electron voice surface (host, top bar, Settings, talk).
const voiceFlags = createVoiceFlagStore(createDesktopFeatureFlagSource(), import.meta.env.VITE_MATRIX_FLAGS);

/** `studio_v2_voice` (and `studio_v2`) for Electron Desktop. */
export function useDesktopMatrixAgentEnabled(): boolean {
  return useVoiceFlagStore(voiceFlags).voice;
}
