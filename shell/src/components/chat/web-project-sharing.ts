"use client";

import type { ProjectSharingContext } from "@matrix-os/ui";
import { useEffect, useMemo, useState } from "react";
import { useBrowserOrigin } from "@/hooks/useBrowserOrigin";
import { useShellCollaborationApi } from "@/lib/collaboration-organization";
import { useCollaborationOrganization } from "@/lib/collaboration-organization-state";
import { collaborationRuntimeFromSystemInfo } from "@/lib/collaboration";
import { getGatewayUrl } from "@/lib/gateway";

/** Collaboration for the routed computer, resolved once for the Projects rail and the add-project dialog. */
export function useWebProjectSharingContext(gatewayUrl: string, enabled: boolean): ProjectSharingContext | null {
  const { status, organizationId } = useCollaborationOrganization();
  const active = enabled && status !== "none";
  const api = useShellCollaborationApi(useBrowserOrigin(), active);
  const runtimeId = useCollaborationRuntimeId(active, gatewayUrl);
  return useMemo(() => status !== "none" && active && api && runtimeId
    ? { api, runtimeId, organizationId: status === "member" ? organizationId : null, organizationStatus: status }
    : null, [active, api, organizationId, runtimeId, status]);
}

/**
 * The owner runtime's collaboration identity, or null while unknown, disabled, or unavailable.
 * Without a gateway URL it asks this shell's own gateway, resolved in the browser only.
 */
export function useCollaborationRuntimeId(enabled: boolean, gatewayUrl?: string): string | null {
  const key = gatewayUrl ?? "";
  const [result, setResult] = useState<{ key: string; runtimeId: string | null } | null>(null);
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- the owner runtime identity is client-local gateway state; the bounded request is canceled logically on unmount and does not belong to a user event.
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void fetch(`${gatewayUrl ?? getGatewayUrl()}/api/system/info`, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    }).then((response) => {
      if (!response.ok) throw new Error("Runtime unavailable");
      return response.json();
    }).then((value: unknown) => {
      if (active) setResult({ key, runtimeId: collaborationRuntimeFromSystemInfo(value).runtimeId });
    }).catch((error: unknown) => {
      console.warn("[project-collaboration] runtime identity unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { active = false; };
  }, [enabled, gatewayUrl, key]);
  return enabled && result?.key === key ? result.runtimeId : null;
}
