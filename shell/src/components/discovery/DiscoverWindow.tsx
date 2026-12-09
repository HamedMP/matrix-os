"use client";

import { DiscoverApp } from "@matrix-os/ui/discovery";
import "@matrix-os/ui/discovery.css";
import { getGatewayUrl } from "@/lib/gateway";

/** The `__discover__` built-in on Web Desktop and Web Canvas. Capture needs Matrix Desktop. */
export function DiscoverWindow() {
  return (
    <div className="h-full overflow-hidden" data-testid="discover-window">
      <DiscoverApp baseUrl={getGatewayUrl()} captureAvailable={false} />
    </div>
  );
}
