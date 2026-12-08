import { useState } from "react";
import { useStudioV2VoiceEnabled } from "@matrix-os/ui/matrix-agent";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

/** `studio_v2 && studio_v2_voice` for Electron Desktop. */
export function useDesktopMatrixAgentEnabled(): boolean {
  const [source] = useState(createDesktopFeatureFlagSource);
  return useStudioV2VoiceEnabled(source, import.meta.env.VITE_MATRIX_FLAGS);
}
