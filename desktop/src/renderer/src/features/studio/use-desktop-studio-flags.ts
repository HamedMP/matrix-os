import { useEffect, useState } from "react";
import { create } from "zustand";
import { parseMatrixFlagsList, productionSafeFlagOverrides } from "@matrix-os/contracts/studio";
import { createRegistryFlagLookup, useRegistryFlagLookup, useStudioFlags, type RegistryFlagLookup, type StudioFlags } from "@matrix-os/ui/studio";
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

/**
 * Flat everywhere for now: "vibrancy" makes the rail, titlebar and status bar transparent so the native
 * window material shows through, but no BrowserWindow enables vibrancy, so on macOS they showed the
 * window's plain (light) background next to dark content. Return "vibrancy" once the main process sets it.
 */
export function desktopStudioMaterial(): "vibrancy" | "flat" {
  return "flat";
}

/** The macOS window keeps its traffic lights over Studio's titlebar, which must leave room for them. */
export function desktopTrafficLights(): "native" | "none" {
  return typeof navigator !== "undefined" && /mac/i.test(navigator.platform) ? "native" : "none";
}

let registryLookup: RegistryFlagLookup | null = null;

/** The renderer's one registry flag lookup, for registrations made outside React. */
export function desktopRegistryFlagLookup(): RegistryFlagLookup {
  registryLookup ??= createRegistryFlagLookup(createDesktopFeatureFlagSource(), LOCAL_FLAG_OVERRIDES);
  return registryLookup;
}

/** Per-flag lookup for registry entries owned by other workstreams: hidden when off, follows PostHog. */
export function useDesktopFlagLookup(): (flag: string) => boolean {
  return useRegistryFlagLookup(desktopRegistryFlagLookup());
}
