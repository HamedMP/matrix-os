import type { ForestItem } from "./sidebar-forest.js";
import type { Item } from "./sidebar-items.js";
import type { SidebarComputerSource } from "./sidebar-model.js";

type NodeItem = Extract<Item, { kind: "node" }>;

function excludesSpace(node: ForestItem, id: string): boolean {
  return node.anchor?.spaceExclusions?.includes(id) === true || node.node?.spaceExclusions?.includes(id) === true;
}

export function forestSpaceIds(node: ForestItem): readonly string[] {
  const terminal = node.anchor;
  const assigned = terminal?.spaceIds ?? (terminal?.spaceId ? [terminal.spaceId] : []);
  return [...new Set([...assigned, ...(node.node?.spaceIds ?? [])])].filter((id) => !excludesSpace(node, id));
}

function itemFor(node: ForestItem, root: NodeItem, computers: ReadonlyMap<string, SidebarComputerSource>): NodeItem {
  return { ...root, node, key: node.key, title: node.title, status: node.status,
    updatedAt: node.updatedAt, computer: computers.get(node.computerId) ?? root.computer };
}

/** Leave children under their real parent until a child has an explicit Space placement of its own. */
export function primarySpaceItems(items: readonly Item[], ids: ReadonlySet<string>, computers: ReadonlyMap<string, SidebarComputerSource>): readonly Item[] {
  if (!ids.size) return items;
  return items.flatMap<Item>((item) => {
    if (item.kind !== "node") return [item];
    const top = item;
    const detached: NodeItem[] = [];
    function partition(node: ForestItem, inherited?: string, root = false): ForestItem | null {
      const ownerSpace = forestSpaceIds(node).find((id) => ids.has(id))
        ?? (inherited && !excludesSpace(node, inherited) ? inherited : undefined);
      const children = node.children.flatMap((child) => partition(child, ownerSpace) ?? []);
      const current = children.length === node.children.length && children.every((child, index) => child === node.children[index]) ? node : { ...node, children };
      if (root || ownerSpace === inherited) return current;
      detached.push(itemFor(current, top, computers));
      return null;
    }
    const root = partition(item.node, undefined, true)!;
    return [root === item.node ? item : itemFor(root, item, computers), ...detached];
  });
}

/** A Space may show secondary members, including a child whose parent belongs to the same Space. */
export function scopedSpaceNodes(items: readonly Item[], scopeId: string, ids: ReadonlySet<string>, computers: ReadonlyMap<string, SidebarComputerSource>): NodeItem[] {
  return items.flatMap((item) => {
    if (item.kind !== "node") return [];
    function project(node: ForestItem, inherited: boolean): ForestItem[] {
      const own = forestSpaceIds(node).filter((id) => ids.has(id));
      const here = own.includes(scopeId) || (own.length === 0 && inherited && !excludesSpace(node, scopeId));
      const children = node.children.flatMap((child) => project(child, here));
      return here ? [{ ...node, children }] : children;
    }
    return project(item.node, false).map((node) => itemFor(node, item, computers));
  });
}
