import { DiscoverySidebarPane, discoverTabRef, discoverViewFromRef, registerDiscoveryStudio } from "@matrix-os/ui/discovery";
import type { StudioHost, TabSurfaceProps } from "@matrix-os/ui/studio";
import DiscoveryRoute, { useDesktopDiscoveryClient } from "./DiscoveryRoute";

function DiscoverTab({ tabRef }: TabSurfaceProps) {
  return <DiscoveryRoute studio initialView={discoverViewFromRef(tabRef)} />;
}

/** Registers Discover with Electron Desktop's Studio host (spec 2790; program D12/D13). */
export function registerDiscoveryDesktopStudio(host: StudioHost): void {
  function Sidebar() {
    const client = useDesktopDiscoveryClient();
    if (!client) return null;
    return <DiscoverySidebarPane client={client} onOpen={(view) => host.openTab(discoverTabRef(view), { title: "Discover" })} />;
  }
  registerDiscoveryStudio(host, { surface: DiscoverTab, sidebar: Sidebar });
}
