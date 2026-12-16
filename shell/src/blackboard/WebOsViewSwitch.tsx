"use client";

import { useEffect, type ReactNode } from "react";
import { useDesktopMode } from "@/stores/desktop-mode";
import { BlackboardSurface } from "./BlackboardSurface";
import { blackboardCanRunHere, closeBlackboard, probeBlackboardAvailability, useBlackboardAvailability } from "./availability";

/**
 * Chooses between Desktop/Canvas (children) and the blackboard view. Asks the
 * gateway once whether the blackboard is on; until it answers, a saved
 * blackboard preference shows nothing rather than Desktop chrome, and a closed
 * gate returns the owner to Desktop. `offered` is false outside the owner's own
 * shell (shared views, the native collaboration actor), where it never asks.
 */
export function WebOsViewSwitch({ gatewayUrl, offered = true, children }: { gatewayUrl: string; offered?: boolean; children: ReactNode }) {
  const mode = useDesktopMode((state) => state.mode);
  const available = useBlackboardAvailability((state) => state.available);
  useEffect(() => {
    if (offered && blackboardCanRunHere()) void probeBlackboardAvailability(gatewayUrl);
    else closeBlackboard();
  }, [gatewayUrl, offered]);
  if (mode !== "blackboard") return children;
  if (available !== true) return <div className="h-full w-full" aria-busy="true" />;
  return <BlackboardSurface gatewayUrl={gatewayUrl} />;
}
