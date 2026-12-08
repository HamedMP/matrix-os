"use client";

import { useOrganization } from "@clerk/nextjs";
import { useMemo } from "react";
import { createDiscoveryClient, DiscoverApp, DiscoverTabNavigation, DiscoverTeamSlot, discoverTabRef, discoverViewFromRef, registerDiscoveryStudio } from "@matrix-os/ui/discovery";
import "@matrix-os/ui/discovery.css";
import type { StudioHost, TabSurfaceProps } from "@matrix-os/ui/studio";
import { getGatewayUrl } from "@/lib/gateway";
import { useWebStudioShell } from "@/stores/studio/studio-shell";

function DiscoverTab({ tabRef, active }: TabSurfaceProps) {
  const { organization } = useOrganization();
  const requested = tabRef.kind === "builtin" ? tabRef.instance : undefined;
  if (requested && requested !== organization?.id) return <p>Switch to this organization to open Discover.</p>;
  return <DiscoverTabNavigation organizationId={active ? organization?.id ?? null : null}>
    <div className="h-full overflow-hidden"><DiscoverApp key={organization?.id ?? "personal"} studio baseUrl={getGatewayUrl()} captureAvailable={false} initialView={discoverViewFromRef(tabRef)} /></div>
  </DiscoverTabNavigation>;
}

/** Registers Discover with the Web Studio host (Web Desktop and Web Canvas; spec 2790). */
export function registerDiscoveryWebStudio(host: StudioHost): void {
  function Sidebar({ organizationId }: { organizationId: string }) {
    const collapsed = useWebStudioShell((state) => state.layout.sidebarCollapsed);
    const client = useMemo(() => createDiscoveryClient({ baseUrl: getGatewayUrl() }), []);
    if (collapsed) return null;
    return <DiscoverTeamSlot key={organizationId} organizationId={organizationId} client={client} onOpen={(view) => host.openTab(discoverTabRef(view, organizationId), { title: "Discover" })} />;
  }
  registerDiscoveryStudio(host, { surface: DiscoverTab, sidebar: Sidebar });
}
