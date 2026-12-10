"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { lookupMatrixFlag, parseMatrixFlagsList, productionSafeFlagOverrides } from "@matrix-os/contracts/studio";
import { STORE_STUDIO_FLAG, useStoreEnabled } from "@matrix-os/ui/store";
import { createRegistryFlagLookup, useRegistryFlagLookup, useStudioFlags, type RegistryFlagLookup, type StudioFlags } from "@matrix-os/ui/studio";
import { createWebStorePort } from "@/components/store/web-store-port";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { useGatewayUrl } from "@/lib/use-gateway-url";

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

export const WebStoreFlagContext = createContext(false);
const STORE_LOCALLY_OFF = !lookupMatrixFlag(LOCAL_FLAG_OVERRIDES, STORE_STUDIO_FLAG, true);

/** One Store read for the active gateway, owner and session, shared by both Web views. */
export function useWebStoreGatewayFlag(ownerScope?: string, sessionId?: string | null): boolean {
  const gatewayUrl = useGatewayUrl();
  const authority = useMemo(() => ({ gatewayUrl, ownerScope, sessionId }), [gatewayUrl, ownerScope, sessionId]);
  const port = useMemo(() => STORE_LOCALLY_OFF ? null
    : createWebStorePort(() => undefined, undefined, { baseUrl: authority.gatewayUrl }), [authority]);
  return useStoreEnabled(port);
}

/** Store follows its gateway; other registry entries retain the normal rollout lookup. */
export function useShellFlagLookup(): (flag: string) => boolean {
  const registryFlagOn = useRegistryFlagLookup(shellRegistryFlagLookup());
  const storeEnabled = useContext(WebStoreFlagContext);
  return useCallback((flag: string) => flag === STORE_STUDIO_FLAG ? storeEnabled : registryFlagOn(flag), [registryFlagOn, storeEnabled]);
}
