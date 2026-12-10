"use client";
import { useMemo } from "react";
import { usePrimaryComputer, type PrimaryComputer } from "@matrix-os/ui/owned-computers";
import { fetchMainGatewayJson, type MainGatewayJson } from "@matrix-os/ui/settings";
import { getShellMatrixClient } from "@/lib/matrix-client";

/** Stable for usePrimaryComputer's effect: one authorized-inventory read per mount. */
export const listComputersWithRegion = (input: { includeHostedRegion: true }, options: { signal: AbortSignal }) =>
  getShellMatrixClient().computers.list(input, options);

/**
 * The owner's Main gateway on Web, from the authorized inventory's primary slot, never the shell's current /vm path
 * (a preview or second computer). WS-15's /api/studio/* owner routes only answer there.
 */
export function useMainGatewayJson(): { primary: PrimaryComputer; json: MainGatewayJson | null } {
  const primary = usePrimaryComputer(listComputersWithRegion);
  const gatewayPath = primary.status === "ready" ? primary.gatewayPath : null;
  const json = useMemo(() => gatewayPath === null ? null : fetchMainGatewayJson(`${window.location.origin}${gatewayPath}`), [gatewayPath]);
  return { primary, json };
}
