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

/** Partition before zones or lifecycle hide a parent with independently assigned children. */
export function primarySpaceItems(sources: SidebarSources, items: readonly Item[], isVisible: (item: Item) => boolean): readonly Item[] {
  const ids = new Set(sources.ownerSpaces?.spaces.map(({ id }) => id));
  if (!ids.size) return items;
  const computers = new Map(sources.computers.map((computer) => [computer.id, computer]));
  return items.flatMap<Item>((item) => {
    if (item.kind !== "node") return [item];
    const top = item;
    const detached: NodeItem[] = [];
    function partition(node: ForestItem, inherited: string | undefined, parentVisible: boolean): ForestItem | null {
      const assigned = forestSpaceIds(node).find((id) => ids.has(id));
      const ownerSpace = assigned ?? (inherited && !excludesSpace(node, inherited) ? inherited : undefined);
      const root = node === top.node;
      const separate = !root && (ownerSpace !== inherited || (!!assigned && !parentVisible));
      const visible = (root || separate || parentVisible) && (node.children.length === 0 || isVisible(root ? top : itemFor(node, top, computers)));
      const children = node.children.flatMap((child) => partition(child, ownerSpace, visible) ?? []);
      const current = children.length === node.children.length && children.every((child, index) => child === node.children[index]) ? node : { ...node, children };
      if (!separate) return current;
      detached.push(itemFor(current, top, computers));
      return null;
    }
    const root = partition(item.node, undefined, true)!;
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
      const here = member && isVisible(itemFor(node, top, computers));
      const children = node.children.flatMap((child) => project(child, here));
      return here ? [{ ...node, children }] : children;
    }
    return project(item.node, false).map((node) => itemFor(node, item, computers));
  });
}
