import { useLayoutEffect, useMemo, useRef } from "react";
import {
  studioSpaceComputerKey, studioSpaceItemKey, studioSpaceMembershipProvenance, type StudioSpace,
} from "@matrix-os/contracts/studio";
import { sidebarTerminalKey } from "../model/sidebar-forest.js";
import type { SidebarSpaceItemFact } from "../model/sidebar-owner-spaces.js";
import type { SidebarRow, SidebarScope } from "../model/session-tree.js";
import type { MenuSection } from "./Menu.js";
import { useStudioSpaceAuthority, type StudioSpacesController, type StudioSpacesSnapshot } from "./studio-spaces.js";
import type { StudioSpaceMembershipRead } from "./use-studio-space-memberships.js";

export interface SidebarSpaceDrag {
  rowKey: string;
  itemKey: string;
  authority: symbol;
}

export interface SidebarSpaceActions {
  sections(row: SidebarRow): readonly MenuSection[];
  dragItem(row: SidebarRow): SidebarSpaceDrag | null;
  canDrop(drag: SidebarSpaceDrag, scope: SidebarScope): boolean;
  drop(drag: SidebarSpaceDrag, scope: SidebarScope): void;
}

const NO_MENU: readonly MenuSection[] = [];

export function useSidebarSpaceActions(
  controller: StudioSpacesController,
  snapshot: StudioSpacesSnapshot,
  facts: readonly SidebarSpaceItemFact[],
  read: StudioSpaceMembershipRead,
  notify: (message: string) => void,
): SidebarSpaceActions {
  const authority = useStudioSpaceAuthority(controller);
  const data = useMemo(() => ({
    authority,
    spaces: read.ready && snapshot.status === "ready" ? snapshot.spaces : [],
    facts: new Map(facts.map((fact) => [fact.rowKey, fact])),
    memberships: new Map(read.memberships.map((member) => [`${member.spaceId}|${studioSpaceItemKey(member.item)}`, member])),
    read,
  }), [authority, snapshot, facts, read]);
  const latest = useRef<typeof data | null>(null);
  useLayoutEffect(() => {
    latest.current = data;
    return () => { latest.current = null; };
  }, [data]);

  return useMemo(() => {
    function dragItem(row: SidebarRow): SidebarSpaceDrag | null {
      if (!data.authority || data.spaces.length === 0 || (row.type !== "chat" && row.type !== "session")) return null;
      if (row.type === "session" && row.inert) return null;
      const fact = data.facts.get(row.key) ?? (row.type === "session" && !row.node
        ? data.facts.get(sidebarTerminalKey(row.computerId, row.session.id)) : undefined);
      if (!fact || (row.type === "session" && fact.item.kind === "terminal" && fact.item.incarnation !== row.session.incarnation)) return null;
      return { rowKey: fact.rowKey, itemKey: studioSpaceItemKey(fact.item), authority: data.authority };
    }

    function choices(from: typeof data, drag: SidebarSpaceDrag, fact: SidebarSpaceItemFact) {
      const computerKey = studioSpaceComputerKey(fact.item.computer);
      return from.spaces.flatMap((space) => {
        if (space.placement.kind === "computer" && studioSpaceComputerKey(space.placement.computer) !== computerKey) return [];
        const manual = from.memberships.get(`${space.id}|${drag.itemKey}`);
        return [{ space, member: studioSpaceMembershipProvenance(space, fact.item, { ...fact, manual }).length > 0 }];
      });
    }

    function currentFact(from: typeof data | null, drag: SidebarSpaceDrag) {
      const fact = from?.authority === drag.authority ? from.facts.get(drag.rowKey) : undefined;
      return fact && studioSpaceItemKey(fact.item) === drag.itemKey ? fact : null;
    }

    function apply(drag: SidebarSpaceDrag, target: StudioSpace, present: boolean) {
      const current = () => controller.captureAuthority() === drag.authority;
      const actionStillCurrent = () => current() && latest.current?.read === data.read && data.read.isCurrent() && !!currentFact(latest.current, drag)
        && latest.current?.spaces.some((space) => space.id === target.id && space.revision === target.revision) === true;
      const fact = currentFact(latest.current, drag);
      if (!fact || !actionStillCurrent()) return;
      void controller.setMembership({ id: target.id, baseRevision: target.revision, item: fact.item, present }, { canDispatch: actionStillCurrent }).catch((error: unknown) => {
        if (!current() || error instanceof DOMException && error.name === "AbortError") return;
        console.warn("[studio-spaces] membership update failed", error instanceof Error ? error.name : "UnknownError");
        notify("Couldn't update the Space membership. Try again.");
      });
    }

    function dropAction(drag: SidebarSpaceDrag, scope: SidebarScope) {
      const from = latest.current;
      const fact = currentFact(from, drag);
      if (!from || !fact || !from.read.isCurrent() || controller.captureAuthority() !== drag.authority) return null;
      const options = choices(from, drag, fact);
      if (scope.kind === "space") {
        const match = options.find(({ space, member }) => !member && scope.id === `user:${space.id}`);
        return match ? { space: match.space, present: true } : null;
      }
      if (scope.kind === "unsorted") {
        const assigned = options.filter(({ member }) => member);
        if (assigned.length === 1) return { space: assigned[0]!.space, present: false };
      }
      return null;
    }

    return {
      dragItem,
      sections(row) {
        const drag = dragItem(row);
        const fact = drag && currentFact(data, drag);
        if (!drag || !fact) return NO_MENU;
        const targets = choices(data, drag, fact);
        const items = [true, false].flatMap((present) => {
          const children = targets.filter(({ member }) => member !== present).map(({ space }) => ({
            id: space.id, label: space.name, onSelect: () => apply(drag, space, present),
          }));
          return children.length ? [{
            id: present ? "space-add" : "space-remove", label: present ? "Add to space" : "Remove from space",
            onSelect: () => undefined, children,
          }] : [];
        });
        return items.length ? [{ id: "space-membership", items }] : NO_MENU;
      },
      canDrop: (drag, scope) => dropAction(drag, scope) !== null,
      drop(drag, scope) {
        const action = dropAction(drag, scope);
        if (action) apply(drag, action.space, action.present);
      },
    };
  }, [controller, data, notify]);
}
