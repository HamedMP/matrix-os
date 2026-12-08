import { useState } from "react";
import { parseMatrixFlagsList } from "@matrix-os/contracts/studio";
import { createRegistryFlagLookup, useRegistryFlagLookup, useStudioFlags, type RegistryFlagLookup, type StudioFlags } from "@matrix-os/ui/studio";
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

let registryLookup: RegistryFlagLookup | null = null;

/** Per-flag lookup for registry entries owned by other workstreams: hidden when off, follows PostHog. */
export function useDesktopFlagLookup(): (flag: string) => boolean {
  registryLookup ??= createRegistryFlagLookup(createDesktopFeatureFlagSource(), LOCAL_FLAG_OVERRIDES);
  return useRegistryFlagLookup(registryLookup);
}
