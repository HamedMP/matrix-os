"use client";

import { useEffect, useState } from "react";
import { useGatewayUrl } from "@/lib/use-gateway-url";
import { collaborationRuntimeFromSystemInfo } from "@/lib/collaboration";

/** This page's gateway's collaboration runtime id (from /api/system/info), or null while unknown or disabled. */
export function useWebCollaborationRuntimeId(enabled: boolean): string | null {
  const gatewayUrl = useGatewayUrl();
  const [identity, setIdentity] = useState<{ gatewayUrl: string; runtimeId: string | null }>();
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- the owner runtime identity is client-local gateway state; the bounded request is canceled logically on unmount and does not belong to a user event.
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void fetch(`${gatewayUrl}/api/system/info`, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    }).then((response) => {
      if (!response.ok) throw new Error("Runtime unavailable");
      return response.json();
    }).then((value: unknown) => {
      if (active) setIdentity({ gatewayUrl, runtimeId: collaborationRuntimeFromSystemInfo(value).runtimeId });
    }).catch((error: unknown) => {
      console.warn("[project-collaboration] runtime identity unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { active = false; };
  }, [enabled, gatewayUrl]);
  return enabled && identity?.gatewayUrl === gatewayUrl ? identity.runtimeId : null;
}
