import { createContext, useCallback, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { DiscoveryView } from "@matrix-os/contracts/discovery";
import { DiscoverySidebarGroup } from "./sidebar/DiscoverySidebarGroup.js";
import type { DiscoveryClient } from "./client/discovery-client.js";
import { useDiscoveryCounts } from "./DiscoverySidebarPane.js";

type Slot = { organizationId: string; element: HTMLElement; setClaimed: (claimed: boolean) => void };
const changes = new EventTarget();
let mounted: Slot | null = null;
const snapshot = () => mounted;
const empty = () => null;
function subscribe(listener: () => void) {
  changes.addEventListener("change", listener);
  return () => changes.removeEventListener("change", listener);
}

const ActiveOrganization = createContext<string | null>(null);

/** Only the active Discover tab for this organization may populate its Team sidebar. */
export function DiscoverTabNavigation({ organizationId, children }: { organizationId: string | null; children: ReactNode }) {
  return <ActiveOrganization value={organizationId}>{children}</ActiveOrganization>;
}

/**
 * When Discover is closed or inactive, the group still launches it through its host adapter and
 * shows live counts (R41); it polls only while no tab has claimed the slot.
 */
export function DiscoverTeamSlot({ organizationId, client, onOpen }: { organizationId: string; client?: DiscoveryClient | null; onOpen: (view: DiscoveryView) => void }) {
  const [claimed, setClaimed] = useState(false);
  const counts = useDiscoveryCounts(claimed ? null : client);
  const attach = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const slot = { element, organizationId, setClaimed };
    mounted = slot;
    changes.dispatchEvent(new Event("change"));
    return () => {
      if (mounted === slot) {
        mounted = null;
        changes.dispatchEvent(new Event("change"));
      }
    };
  }, [organizationId]);
  // The slot carries the Studio rail styling and palette for the tab navigation portaled into it.
  return <><div ref={attach} className="mdisc-team-slot mdisc-rail-nav" />{claimed ? null : <DiscoverySidebarGroup rail title="Discovery" counts={counts} active={null} onSelect={onOpen} />}</>;
}

/** Move the actual tab navigation so its selected programme, filters and active row stay in sync. */
export function DiscoverNavigationLocation({ children }: { children: ReactNode }) {
  const organizationId = useContext(ActiveOrganization);
  const current = useSyncExternalStore(subscribe, snapshot, empty);
  const slot = current?.organizationId === organizationId ? current : null;
  useLayoutEffect(() => {
    if (!slot) return;
    slot.setClaimed(true);
    return () => slot.setClaimed(false);
  }, [slot]);
  return slot ? createPortal(children, slot.element) : <aside className="mdisc-aside">{children}</aside>;
}
