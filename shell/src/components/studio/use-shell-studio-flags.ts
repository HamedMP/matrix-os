"use client";

import { useState } from "react";
import { lookupMatrixFlag, parseMatrixFlagsList } from "@matrix-os/contracts/studio";
import { useStudioFlags, type StudioFlags } from "@matrix-os/ui/studio";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";

// swarm-stub: client.flags.get from WS-2 replaces PostHog + the local MATRIX_FLAGS list.
const LOCAL_FLAG_OVERRIDES = parseMatrixFlagsList(process.env.NEXT_PUBLIC_MATRIX_FLAGS);

/** The Studio gates for Web Desktop and Web Canvas (fail closed without PostHog unless MATRIX_FLAGS lists them). */
export function useShellStudioFlags(): StudioFlags {
  const [source] = useState(() => getShellFeatureFlagSource());
  return useStudioFlags(source, { overrides: LOCAL_FLAG_OVERRIDES });
}

/** Per-flag lookup for registry entries owned by other workstreams (hidden when off). */
// swarm-stub: client.flags.get from WS-2 replaces this lookup.
export function shellFlagLookup(flag: string): boolean {
  return lookupMatrixFlag(LOCAL_FLAG_OVERRIDES, flag, false);
}
