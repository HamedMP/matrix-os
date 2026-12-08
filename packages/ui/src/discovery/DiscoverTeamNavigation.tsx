import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { DiscoveryView } from "@matrix-os/contracts/discovery";
import { DiscoverySidebarGroup } from "./sidebar/DiscoverySidebarGroup.js";
import { discoverNavigationTitle, publishDiscoverOrganizationName, useDiscoverOrganizationName } from "./organization-names.js";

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
export function DiscoverTeamSlot({ organizationId, organizationName, onOpen }: { organizationId: string; organizationName?: string; onOpen: (view: DiscoveryView) => void }) {
  const [claimed, setClaimed] = useState(false);
  useEffect(() => { publishDiscoverOrganizationName(organizationId, organizationName); }, [organizationId, organizationName]);
  const name = useDiscoverOrganizationName(organizationId);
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
  return <><div ref={attach} className="mdisc-team-slot mdisc-rail-nav" />{claimed ? null : <DiscoverySidebarGroup rail title={discoverNavigationTitle(name)} counts={null} active={null} onSelect={onOpen} />}</>;
}

/** A collapsed Team rail renders no group, but still publishes the live organization name (D65). */
export function DiscoverOrganizationName({ organizationId, organizationName }: { organizationId: string; organizationName?: string }) {
  useEffect(() => { publishDiscoverOrganizationName(organizationId, organizationName); }, [organizationId, organizationName]);
  return null;
}

/** The navigation title for the active Discover tab: its organization's live name, or none (personal). */
export function useDiscoverNavigationTitle(): string {
  return discoverNavigationTitle(useDiscoverOrganizationName(useContext(ActiveOrganization)));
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
