"use client";

import { useCallback, useMemo } from "react";
import { useWs9Flags } from "@matrix-os/ui/desktop";
import { getGatewayUrl } from "@/lib/gateway";
import { useWebComputerLabel } from "./web-computer-label";

/**
 * Web Desktop windows' Figma 8.3 identity header (WS-9, `studio_v2_ws9`), the Web side of
 * Electron's studioChrome. Undefined while the flag is off or not yet known (fail closed).
 */
export function useWebStudioWindowChrome(): { subtitle: string | null } | undefined {
  const gatewayUrl = getGatewayUrl();
  const loadFlags = useCallback(async () => {
    const response = await fetch(`${gatewayUrl}/api/ws9/flags`, { cache: "no-store", signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error(`ws9 flags ${response.status}`);
    return response.json() as Promise<unknown>;
  }, [gatewayUrl]);
  const flags = useWs9Flags(gatewayUrl, loadFlags);
  const subtitle = useWebComputerLabel();
  const on = flags?.studio_v2_ws9 === true;
  return useMemo(() => (on ? { subtitle } : undefined), [on, subtitle]);
}
