"use client";

import { useState } from "react";
import { parseMatrixFlagsList, productionSafeFlagOverrides } from "@matrix-os/contracts/studio";
import { createRegistryFlagLookup, useRegistryFlagLookup, useStudioFlags, type RegistryFlagLookup, type StudioFlags } from "@matrix-os/ui/studio";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";

// swarm-stub: client.flags.get from WS-2 replaces PostHog + the local MATRIX_FLAGS list.
// Forced-on entries apply in dev builds only; in production PostHog decides (a listed `-name` still turns a flag off).
const LOCAL_FLAG_OVERRIDES = productionSafeFlagOverrides(parseMatrixFlagsList(process.env.NEXT_PUBLIC_MATRIX_FLAGS), process.env.NODE_ENV !== "production");

/** The Studio gates for Web Desktop and Web Canvas (fail closed without PostHog unless MATRIX_FLAGS lists them). */
export function useShellStudioFlags(): StudioFlags {
  const [source] = useState(() => getShellFeatureFlagSource());
  return useStudioFlags(source, { overrides: LOCAL_FLAG_OVERRIDES });
}

let registryLookup: RegistryFlagLookup | null = null;

/** The renderer's one registry flag lookup, for registrations made outside React. */
export function shellRegistryFlagLookup(): RegistryFlagLookup {
  registryLookup ??= createRegistryFlagLookup(getShellFeatureFlagSource(), LOCAL_FLAG_OVERRIDES);
  return registryLookup;
}

/** Per-flag lookup for registry entries owned by other workstreams: hidden when off, follows PostHog. */
export function useShellFlagLookup(): (flag: string) => boolean {
  return useRegistryFlagLookup(shellRegistryFlagLookup());
}
