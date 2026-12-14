import type { WorldSnapshot } from "@mos/client";
import type { LiveItem } from "./live";
import type { Scope } from "./scope";
import { itemInScope } from "./scope-membership";

export const rowId = (item: LiveItem) => `${item.computerId}:${item.sessionIds[0] ?? item.id}`;

export type TreeRow = {
  readonly item: LiveItem;
  readonly id: string;
  readonly depth: number;
  children: number;
};

export const scopedRows = (
  world: WorldSnapshot,
  scope: Scope,
  items: readonly LiveItem[],
  folded: ReadonlySet<string>,
) => {
  const parents = new Set(items.flatMap((item) => (item.parentId ? [`${item.computerId}:${item.parentId}`] : [])));
  const rows: TreeRow[] = [];
  const path: (TreeRow | undefined)[] = [];
  let hidden = Infinity;
  for (const item of items) {
    const level = item.depth ?? 0;
    if (level > hidden) continue;
    hidden = Infinity;
    path.length = level;
    if (!itemInScope(world, scope, item)) continue;
    if (
      !item.tab &&
      scope.kind !== "space" &&
      !item.parentId &&
      !item.localTerminal &&
      !item.sessionIds.some((id) => id.startsWith("ses_live-") || parents.has(`${item.computerId}:${id}`))
    )
      continue;
    const parent = path[level - 1];
    if (parent) {
      parent.children++;
      if (folded.has(parent.id)) {
        hidden = level;
        continue;
      }
    }
    const row = { item, id: rowId(item), depth: parent ? parent.depth + 1 : 0, children: 0 };
    path[level] = row;
    rows.push(row);
  }
  return rows;
};
