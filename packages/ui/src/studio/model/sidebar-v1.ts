import type { SidebarRow } from "./session-tree.js";

export type StudioScopeItemRow = Extract<SidebarRow, { type: "chat" | "session" }>;

/** An owner Space and its verified members, shared by the sidebar and the page. */
export interface StudioSidebarOwnerSpace {
  id: string;
  label: string;
  pinned: boolean;
  membersStatus?: "pending" | "ready" | "unavailable";
  rows: readonly StudioScopeItemRow[];
}

const fnv = (value: string, seed: number) => {
  let hash = seed >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
};

/** Preserve the V1 token stored in existing scoped tab refs. */
export function studioScopeToken(id: string): string {
  const slug = id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 48).replace(/-+$/, "");
  const hash = `${fnv(id, 0x811c9dc5)}${fnv(id, 0x9e3779b9)}`;
  return slug ? `${slug}-${hash}` : hash;
}

/** Fields the renderer uses from the decoded owner Space record. */
export interface StudioSpaceRecord {
  id: string;
  name: string;
  pinned: boolean;
  revision: number;
}

export interface StudioSpaceMember<Item> {
  spaceId: string;
  item: Item;
  present: boolean;
}

/** Resolve membership only for exact live rows and loaded owner Space records. */
export function projectStudioOwnerSpaces<Item>({ spaces, items, memberships, itemKey }: {
  spaces: readonly StudioSpaceRecord[];
  items: readonly { row: StudioScopeItemRow; item: Item }[];
  memberships: readonly StudioSpaceMember<Item>[];
  itemKey(item: Item): string;
}): StudioSidebarOwnerSpace[] {
  const projected = new Map(spaces.map((space) => [space.id, { id: `user:${space.id}`, label: space.name, pinned: space.pinned, rows: [] as StudioScopeItemRow[] }]));
  const assignments = new Map<string, Set<string>>();
  for (const membership of memberships) {
    if (!membership.present || !projected.has(membership.spaceId)) continue;
    const key = itemKey(membership.item);
    const assigned = assignments.get(key) ?? new Set<string>();
    assigned.add(membership.spaceId);
    assignments.set(key, assigned);
  }
  for (const { row, item } of items) {
    for (const id of assignments.get(itemKey(item)) ?? []) projected.get(id)?.rows.push(row);
  }
  return [...projected.values()];
}
