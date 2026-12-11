import { useEffect, useMemo, useState } from "react";
import { studioSpaceItemKey, type StudioSpaceItem, type StudioSpaceMembership } from "@matrix-os/contracts/studio";
import type { SidebarSpaceItemFact } from "../model/sidebar-owner-spaces.js";
import type { StudioSpacesController, StudioSpacesSnapshot } from "./studio-spaces.js";

const EMPTY: readonly StudioSpaceMembership[] = [];
const BATCH_SIZE = 30;

export function useStudioSpaceMemberships(
  controller: StudioSpacesController,
  snapshot: StudioSpacesSnapshot,
  items: readonly SidebarSpaceItemFact[],
) {
  const request = useMemo(() => JSON.stringify([...new Map(items.map(({ item }) => [studioSpaceItemKey(item), item])).values()]), [items]);
  const revision = useMemo(() => snapshot.spaces.map(({ id, revision }) => `${id}:${revision}`).join(","), [snapshot.spaces]);
  const authority = controller.captureAuthority();
  const [loaded, setLoaded] = useState<{ authority: symbol; request: string; memberships: readonly StudioSpaceMembership[] } | null>(null);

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
      if (current()) setLoaded({ authority: authority!, request, memberships });
    }
    void read().catch((error: unknown) => {
      if (!current()) return;
      console.warn("[studio-spaces] memberships unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { active = false; };
  }, [authority, controller, request, revision, snapshot.status]);

  return loaded && loaded.authority === authority && loaded.request === request && snapshot.status === "ready" ? loaded.memberships : EMPTY;
}
