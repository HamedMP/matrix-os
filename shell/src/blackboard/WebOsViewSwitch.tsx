"use client";

import { useEffect, type ReactNode } from "react";
import { useDesktopMode } from "@/stores/desktop-mode";
import { BlackboardSurface } from "./BlackboardSurface";
import { probeBlackboardAvailability, useBlackboardAvailability } from "./availability";

/**
 * Chooses between Desktop/Canvas (children) and the blackboard view. Asks the
 * gateway once whether the blackboard is on; until it answers, a saved
 * blackboard preference shows nothing rather than Desktop chrome, and a closed
 * gate returns the owner to Desktop.
 */
export function WebOsViewSwitch({ gatewayUrl, children }: { gatewayUrl: string; children: ReactNode }) {
  const mode = useDesktopMode((state) => state.mode);
  const available = useBlackboardAvailability((state) => state.available);
  useEffect(() => {
    void probeBlackboardAvailability(gatewayUrl);
  }, [gatewayUrl]);
  if (mode !== "blackboard") return children;
  if (available !== true) return <div className="h-full w-full" aria-busy="true" />;
  return <BlackboardSurface gatewayUrl={gatewayUrl} />;
}
