import { DiscoverTabNavigation, DiscoverTeamSlot, discoverTabRef, discoverViewFromRef, registerDiscoveryStudio } from "@matrix-os/ui/discovery";
import type { StudioHost, TabSurfaceProps } from "@matrix-os/ui/studio";
import DiscoveryRoute, { useDesktopDiscoveryClient } from "./DiscoveryRoute";
import { useConnection } from "../../stores/connection";
import { useStudioShell } from "../../stores/studio/studio-shell";

function DiscoverTab({ tabRef, active }: TabSurfaceProps) {
  const organizationId = useConnection((state) => state.organizationId);
  const requested = tabRef.kind === "builtin" ? tabRef.instance : undefined;
  if (requested && requested !== organizationId) return <p>Switch to this organization to open Discover.</p>;
  return <DiscoverTabNavigation organizationId={active ? organizationId : null}>
    <DiscoveryRoute key={organizationId ?? "personal"} studio initialView={discoverViewFromRef(tabRef)} />
  </DiscoverTabNavigation>;
}

/** Registers Discover with Electron Desktop's Studio host (spec 2790; program D12/D13). */
export function registerDiscoveryDesktopStudio(host: StudioHost): void {
  function Sidebar({ organizationId }: { organizationId: string }) {
    const collapsed = useStudioShell((state) => state.layout.sidebarCollapsed);
    const client = useDesktopDiscoveryClient();
    if (collapsed) return null;
    return <DiscoverTeamSlot key={organizationId} organizationId={organizationId} client={client} onOpen={(view) => host.openTab(discoverTabRef(view, organizationId), { title: "Discover" })} />;
  }
  registerDiscoveryStudio(host, { surface: DiscoverTab, sidebar: Sidebar });
}
