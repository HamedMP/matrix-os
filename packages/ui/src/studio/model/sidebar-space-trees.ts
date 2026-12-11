import type { ForestItem } from "./sidebar-forest.js";
import type { Item } from "./sidebar-items.js";
import type { SidebarComputerSource, SidebarSources } from "./sidebar-model.js";

type NodeItem = Extract<Item, { kind: "node" }>;

function excludesSpace(node: ForestItem, id: string): boolean {
  const represented = node.kind === "agent" ? node.node : node.anchor;
  return represented?.spaceExclusions?.includes(id) === true;
}

export function forestSpaceIds(node: ForestItem): readonly string[] {
  const terminal = node.anchor;
  const assigned = terminal?.spaceIds ?? (terminal?.spaceId ? [terminal.spaceId] : []);
  return [...new Set([
    ...assigned.filter((id) => !terminal?.spaceExclusions?.includes(id)),
    ...(node.node?.spaceIds ?? []).filter((id) => !node.node?.spaceExclusions?.includes(id)),
  ])];
}

function itemFor(node: ForestItem, root: NodeItem, computers: ReadonlyMap<string, SidebarComputerSource>): NodeItem {
  return { ...root, node, key: node.key, title: node.title, status: node.status,
    updatedAt: node.updatedAt, computer: computers.get(node.computerId) ?? root.computer };
}

function withChildren(node: ForestItem, children: ForestItem[]): ForestItem {
  return children.length === node.children.length && children.every((child, index) => child === node.children[index])
    ? node : { ...node, children };
}

function splitAssignedBranches(children: ForestItem[], assigned: (node: ForestItem) => boolean) {
  const separate: ForestItem[] = [];
  function retain(node: ForestItem): ForestItem[] {
    if (assigned(node)) {
      separate.push(node);
      return [];
    }
    return [withChildren(node, node.children.flatMap(retain))];
  }
  const remaining = children.flatMap(retain);
  return { remaining, separate };
}

/** Partition before zones or lifecycle hide a parent with independently assigned children. */
export function primarySpaceItems(sources: SidebarSources, items: readonly Item[], isVisible: (item: Item) => boolean): readonly Item[] {
  const ids = new Set(sources.ownerSpaces?.spaces.map(({ id }) => id));
  if (!ids.size) return items;
  const computers = new Map(sources.computers.map((computer) => [computer.id, computer]));
  return items.flatMap<Item>((item) => {
    if (item.kind !== "node") return [item];
    const top = item;
    const detached: NodeItem[] = [];
    function partition(node: ForestItem, inherited: string | undefined): ForestItem | null {
      const assigned = forestSpaceIds(node).find((id) => ids.has(id));
      const ownerSpace = assigned ?? (inherited && !excludesSpace(node, inherited) ? inherited : undefined);
      const children = node.children.flatMap((child) => partition(child, ownerSpace) ?? []);
      let current = withChildren(node, children);
      // Another Space's working child cannot keep this coordinator visible after that child moves.
      if (children.length && !isVisible(itemFor(current, top, computers))) {
        const { remaining, separate } = splitAssignedBranches(children, (child) => forestSpaceIds(child).some((id) => ids.has(id)));
        current = withChildren(current, remaining);
        detached.push(...separate.map((child) => itemFor(child, top, computers)));
      }
      if (node === top.node || ownerSpace === inherited) return current;
      detached.push(itemFor(current, top, computers));
      return null;
    }
    const root = partition(item.node, undefined)!;
    return [root === item.node ? item : itemFor(root, item, computers), ...detached];
  });
}

/** A Space may show secondary members, including a child whose parent belongs to the same Space. */
export function scopedSpaceNodes(sources: SidebarSources, items: readonly Item[], scopeId: string, isVisible: (item: Item) => boolean): NodeItem[] {
  const ids = new Set(sources.ownerSpaces?.spaces.map(({ id }) => id));
  const computers = new Map(sources.computers.map((computer) => [computer.id, computer]));
  return items.flatMap((item) => {
    if (item.kind !== "node") return [];
    const top = item;
    function project(node: ForestItem, inherited: boolean): ForestItem[] {
      const own = forestSpaceIds(node).filter((id) => ids.has(id));
      const member = own.includes(scopeId) || (own.length === 0 && inherited && !excludesSpace(node, scopeId));
      const children = node.children.flatMap((child) => project(child, member));
      if (!member) return children;
      const current = withChildren(node, children);
      if (isVisible(itemFor(current, top, computers))) return [current];
      return splitAssignedBranches(children, (child) => forestSpaceIds(child).includes(scopeId)).separate;
    }
    return project(item.node, false).map((node) => itemFor(node, item, computers));
  });
}
