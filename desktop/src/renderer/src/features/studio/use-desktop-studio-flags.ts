import { useEffect, useState } from "react";
import { create } from "zustand";
import { lookupMatrixFlag, parseMatrixFlagsList, productionSafeFlagOverrides } from "@matrix-os/contracts/studio";
import { useStudioFlags, type StudioFlags } from "@matrix-os/ui/studio";
import { createDesktopFeatureFlagSource } from "../support/desktop-feature-flags";

// swarm-stub: client.flags.get from WS-2 replaces PostHog + the local MATRIX_FLAGS list.
// Forced-on entries apply in dev builds only; in production PostHog decides (a listed `-name` still turns a flag off).
const env = import.meta.env as Record<string, string | boolean | undefined>;
const LOCAL_FLAG_OVERRIDES = productionSafeFlagOverrides(parseMatrixFlagsList(env.VITE_MATRIX_FLAGS as string | undefined), env.DEV === true);

/** The Studio gates for Electron Desktop. */
export function useDesktopStudioFlags(): StudioFlags {
  const [source] = useState(createDesktopFeatureFlagSource);
  return useStudioFlags(source, { overrides: LOCAL_FLAG_OVERRIDES });
}

/**
 * The shell gate, subscribed once for the whole renderer: `DesktopStudioFlagsBridge` (mounted in App)
 * publishes it here and every Studio tab pane reads it, so mounted tabs never exhaust the PostHog
 * subscription limit and all follow a flag turned off.
 */
export const useDesktopStudioGate = create<{ shell: boolean | null }>(() => ({ shell: null }));

export function DesktopStudioFlagsBridge(): null {
  const { shell } = useDesktopStudioFlags();
  useEffect(() => { useDesktopStudioGate.setState({ shell }); }, [shell]);
  return null;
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
