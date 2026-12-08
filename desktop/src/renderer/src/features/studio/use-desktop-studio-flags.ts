import { useState } from "react";
import { lookupMatrixFlag, parseMatrixFlagsList } from "@matrix-os/contracts/studio";
import { useStudioFlags, type StudioFlags } from "@matrix-os/ui/studio";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

// swarm-stub: client.flags.get from WS-2 replaces PostHog + the local MATRIX_FLAGS list.
const LOCAL_FLAG_OVERRIDES = parseMatrixFlagsList((import.meta.env as Record<string, string | undefined>).VITE_MATRIX_FLAGS);

/** The Studio gates for Electron Desktop. */
export function useDesktopStudioFlags(): StudioFlags {
  const [source] = useState(createDesktopFeatureFlagSource);
  return useStudioFlags(source, { overrides: LOCAL_FLAG_OVERRIDES });
}

export function desktopStudioMaterial(): "vibrancy" | "flat" {
  return typeof navigator !== "undefined" && /mac/i.test(navigator.platform) ? "vibrancy" : "flat";
}

/** Per-flag lookup for registry entries owned by other workstreams (hidden when off). */
// swarm-stub: client.flags.get from WS-2 replaces this lookup.
export function useDesktopFlagLookup(): (flag: string) => boolean {
  // Fail closed: a flag not in the local list and not answered by WS-2's client is off.
  return (flag: string) => lookupMatrixFlag(LOCAL_FLAG_OVERRIDES, flag, false);
}
