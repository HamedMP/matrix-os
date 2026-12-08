"use client";

import { useMemo } from "react";
import { createDiscoveryClient, DiscoverApp, DiscoverySidebarPane, discoverTabRef, discoverViewFromRef, registerDiscoveryStudio } from "@matrix-os/ui/discovery";
import "@matrix-os/ui/discovery.css";
import type { StudioHost, TabSurfaceProps } from "@matrix-os/ui/studio";
import { getGatewayUrl } from "@/lib/gateway";

function DiscoverTab({ tabRef }: TabSurfaceProps) {
  return <div className="h-full overflow-hidden"><DiscoverApp studio baseUrl={getGatewayUrl()} captureAvailable={false} initialView={discoverViewFromRef(tabRef)} /></div>;
}

/** Registers Discover with the Web Studio host (Web Desktop and Web Canvas; spec 2790). */
export function registerDiscoveryWebStudio(host: StudioHost): void {
  function Sidebar() {
    const client = useMemo(() => createDiscoveryClient({ baseUrl: getGatewayUrl() }), []);
    return <DiscoverySidebarPane client={client} onOpen={(view) => host.openTab(discoverTabRef(view), { title: "Discover" })} />;
  }
  registerDiscoveryStudio(host, { surface: DiscoverTab, sidebar: Sidebar });
}
