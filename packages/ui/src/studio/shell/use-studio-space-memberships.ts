import { useEffect, useMemo, useState } from "react";
import { studioSpaceItemKey, type StudioSpaceItem, type StudioSpaceMembership } from "@matrix-os/contracts/studio";
import type { SidebarSpaceItemFact } from "../model/sidebar-owner-spaces.js";
import { useStudioSpaceAuthority, type StudioSpacesController, type StudioSpacesSnapshot } from "./studio-spaces.js";

const EMPTY: readonly StudioSpaceMembership[] = [];
const BATCH_SIZE = 30;
const revisions = (snapshot: StudioSpacesSnapshot) => snapshot.spaces.map(({ id, revision }) => `${id}:${revision}`).sort().join(",");

export interface StudioSpaceMembershipRead {
  memberships: readonly StudioSpaceMembership[];
  ready: boolean;
  isCurrent(): boolean;
}

export function useStudioSpaceMembershipRead(
  controller: StudioSpacesController,
  snapshot: StudioSpacesSnapshot,
  items: readonly SidebarSpaceItemFact[],
): StudioSpaceMembershipRead {
  const request = useMemo(() => JSON.stringify([...new Map(items.map(({ item }) => [studioSpaceItemKey(item), item])).values()]), [items]);
  const revision = useMemo(() => revisions(snapshot), [snapshot]);
  const authority = useStudioSpaceAuthority(controller);
  const [loaded, setLoaded] = useState<{ authority: symbol; request: string; revision: string; memberships: readonly StudioSpaceMembership[] } | null>(null);

  useEffect(() => {
    if (!authority || snapshot.status !== "ready" || !revision || request === "[]") return;
    let active = true;
    const current = () => active && controller.captureAuthority() === authority;
    async function read() {
      const items = JSON.parse(request) as StudioSpaceItem[];
      const memberships: StudioSpaceMembership[] = [];
      for (let offset = 0; offset < items.length && current(); offset += BATCH_SIZE) {
        memberships.push(...await controller.members(items.slice(offset, offset + BATCH_SIZE)));
      }
      if (current()) setLoaded({ authority: authority!, request, revision, memberships });
    }
    void read().catch((error: unknown) => {
      if (!current()) return;
      console.warn("[studio-spaces] memberships unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { active = false; };
  }, [authority, controller, request, revision, snapshot.status]);

  const matched = loaded && loaded.authority === authority && loaded.request === request ? loaded : null;
  const ready = !!authority && snapshot.status === "ready" && (!revision || request === "[]" || matched?.revision === revision);
  return useMemo(() => ({
    memberships: snapshot.status === "ready" ? matched?.memberships ?? EMPTY : EMPTY,
    ready,
    isCurrent() {
      const current = controller.getSnapshot();
      return ready && controller.captureAuthority() === authority && current.status === "ready" && revisions(current) === revision;
    },
  }), [snapshot.status, matched, ready, controller, authority, revision]);
}

export function useStudioSpaceMemberships(controller: StudioSpacesController, snapshot: StudioSpacesSnapshot, items: readonly SidebarSpaceItemFact[]) {
  return useStudioSpaceMembershipRead(controller, snapshot, items).memberships;
}
