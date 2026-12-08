import { createContext, useCallback, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { DiscoveryView } from "@matrix-os/contracts/discovery";
import { DiscoverySidebarGroup } from "./sidebar/DiscoverySidebarGroup.js";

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
 * When Discover is closed, the group can still launch it through its host adapter. It shows no
 * counts: `/status` counts the whole computer, not this organization (org-scoped counts wait on
 * the organization's Discover host, WS-11 OrgComputerRef).
 */
export function DiscoverTeamSlot({ organizationId, onOpen }: { organizationId: string; onOpen: (view: DiscoveryView) => void }) {
  const [claimed, setClaimed] = useState(false);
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
  return <><div ref={attach} className="mdisc-team-slot mdisc-rail-nav" />{claimed ? null : <DiscoverySidebarGroup rail title="Discovery" counts={null} active={null} onSelect={onOpen} />}</>;
}

/**
 * Move the actual tab navigation so its selected programme, filters and active row stay in sync.
 * `children` receives where it renders: in the organization's Team sidebar or inline in the tab.
 */
export function DiscoverNavigationLocation({ children }: { children: (placement: "team" | "inline") => ReactNode }) {
  const organizationId = useContext(ActiveOrganization);
  const current = useSyncExternalStore(subscribe, snapshot, empty);
  const slot = current?.organizationId === organizationId ? current : null;
  useLayoutEffect(() => {
    if (!slot) return;
    slot.setClaimed(true);
    return () => slot.setClaimed(false);
  }, [slot]);
  return slot ? createPortal(children("team"), slot.element) : <aside className="mdisc-aside">{children("inline")}</aside>;
}
