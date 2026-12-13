import { createElement, useEffect, useState, useSyncExternalStore } from "react";
import { create } from "zustand";
import { parseMatrixFlagsList, productionSafeFlagOverrides } from "@matrix-os/contracts/studio";
import { createRegistryFlagLookup, useRegistryFlagLookup, useStudioFlags, type RegistryFlagLookup, type StudioFlags } from "@matrix-os/ui/studio";
import { createDesktopFeatureFlagSource, desktopFeatureFlagClientRevision, onDesktopFeatureFlagClientChange } from "../support/desktop-feature-flags";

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

function watchStudioFlagClient(update: () => void): () => void {
  return onDesktopFeatureFlagClientChange(() => {
    useDesktopStudioGate.setState({ shell: null });
    update();
  });
}

export function DesktopStudioFlagsBridge() {
  const revision = useSyncExternalStore(watchStudioFlagClient, desktopFeatureFlagClientRevision);
  return createElement(StudioFlagPublisher, { key: revision, revision });
}

function StudioFlagPublisher({ revision }: { revision: number }): null {
  const { shell } = useDesktopStudioFlags();
  useEffect(() => {
    if (revision === desktopFeatureFlagClientRevision()) useDesktopStudioGate.setState({ shell });
  }, [revision, shell]);
  return null;
}

export function desktopStudioMaterial(): "vibrancy" | "flat" {
  return typeof navigator !== "undefined" && /mac/i.test(navigator.platform) ? "vibrancy" : "flat";
}

let registryLookup: RegistryFlagLookup | null = null;
function getRegistryLookup(): RegistryFlagLookup {
  return registryLookup ??= createRegistryFlagLookup(createDesktopFeatureFlagSource(), LOCAL_FLAG_OVERRIDES);
}

export function isDesktopStudioFlagOn(flag: string): boolean {
  return getRegistryLookup().isFlagOn(flag);
}

/** Per-flag lookup for registry entries owned by other workstreams: hidden when off, follows PostHog. */
export function useDesktopFlagLookup(): (flag: string) => boolean {
  return useRegistryFlagLookup(getRegistryLookup());
}
