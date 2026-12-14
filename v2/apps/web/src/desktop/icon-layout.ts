import type { DesktopCell, DesktopIconSize, DesktopPreferences, DesktopSortKey } from "@mos/contracts";

import type { MatrixApp } from "../apps/registry";
import type { Area } from "./windows";

export type DesktopItem = {
  readonly id: string;
  readonly name: string;
  readonly addedAt?: number | undefined;
  readonly openedAt?: number | undefined;
} & (
  | { readonly kind: "app"; readonly app: MatrixApp; readonly folderId?: string | undefined }
  | { readonly kind: "folder" }
);

export type Placement = DesktopItem & { readonly cell: DesktopCell };
export type Point = { readonly x: number; readonly y: number };

const spacing = {
  small: { width: 76, height: 72 },
  medium: { width: 88, height: 92 },
  large: { width: 100, height: 104 },
} as const;
export const gridInset = 12;
const dockClearance = 88;

export const gridFor = (area: Area, size: DesktopIconSize, count: number) => {
  const { width, height } = spacing[size];
  const rows = Math.min(256, Math.max(1, Math.floor((area.height - gridInset - dockClearance) / height)));
  const visibleColumns = Math.max(1, Math.floor((area.width - gridInset * 2) / width));
  const columns = Math.min(256, Math.max(visibleColumns, Math.ceil(count / rows)));
  return { width, height, rows, columns };
};
export type IconGrid = ReturnType<typeof gridFor>;

export const pointFor = (cell: DesktopCell, grid: IconGrid): Point => ({
  x: gridInset + cell.column * grid.width,
  y: gridInset + cell.row * grid.height,
});

const cellKey = ({ column, row }: DesktopCell) => `${column}:${row}`;
const cellsOf = ({ columns, rows }: IconGrid) =>
  Array.from({ length: columns * rows }, (_, index) => ({ column: Math.floor(index / rows), row: index % rows }));
const distance = (a: DesktopCell, b: DesktopCell) => (a.column - b.column) ** 2 + (a.row - b.row) ** 2;

const existingCell = (cell: DesktopCell, grid: IconGrid) => cell.column < grid.columns && cell.row < grid.rows;

const nearestFree = (free: readonly DesktopCell[], target: DesktopCell) =>
  free.reduce<DesktopCell | undefined>(
    (best, cell) => (!best || distance(cell, target) < distance(best, target) ? cell : best),
    undefined,
  );

export const desktopItems = (apps: readonly MatrixApp[], desktop: DesktopPreferences): DesktopItem[] => {
  const metadata = new Map(desktop.icons.map((icon) => [icon.id, icon]));
  const folders = new Set(desktop.folders.map((folder) => folder.id));
  const shortcuts = apps.flatMap((app): DesktopItem[] => {
    const id = `app:${app.id}`;
    const icon = metadata.get(id);
    if (icon?.trashed) return [];
    return [
      {
        id,
        name: icon?.name ?? app.name,
        kind: "app",
        app,
        folderId: icon?.folderId && folders.has(icon.folderId) ? icon.folderId : undefined,
        openedAt: icon?.openedAt,
        addedAt: icon?.addedAt,
      },
    ];
  });
  return [...shortcuts, ...desktop.folders.map((folder) => ({ ...folder, kind: "folder" as const }))];
};

export const placeItems = (items: readonly DesktopItem[], desktop: DesktopPreferences, grid: IconGrid) => {
  const stored = new Map(desktop.icons.map(({ id, cell }) => [id, cell]));
  const occupied = new Set<string>();
  const slots = new Map<string, DesktopCell>();
  for (const item of items) {
    const cell = stored.get(item.id);
    if (cell && existingCell(cell, grid) && !occupied.has(cellKey(cell))) {
      occupied.add(cellKey(cell));
      slots.set(item.id, cell);
    }
  }
  let free = cellsOf(grid).filter((cell) => !occupied.has(cellKey(cell)));
  return items.flatMap((item): Placement[] => {
    const pinned = slots.get(item.id);
    if (pinned) return [{ ...item, cell: pinned }];
    const target = stored.get(item.id);
    const cell = target ? nearestFree(free, target) : free[0];
    if (!cell) return [];
    free = free.filter((choice) => choice !== cell);
    return [{ ...item, cell }];
  });
};

export const tidiedCells = (placed: readonly Placement[], grid: IconGrid, by?: DesktopSortKey) => {
  const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const sorted = placed.toSorted((a, b) => {
    const byName = names.compare(a.name, b.name);
    if (by === "name") return byName;
    if (by === "kind") return b.kind.localeCompare(a.kind) || byName;
    if (by)
      return (
        (b[by === "dateAdded" ? "addedAt" : "openedAt"] ?? 0) - (a[by === "dateAdded" ? "addedAt" : "openedAt"] ?? 0) ||
        byName
      );
    return a.cell.column - b.cell.column || a.cell.row - b.cell.row;
  });
  const cells = cellsOf(grid);
  return sorted.flatMap((item, index) => {
    const cell = cells[index];
    return cell ? [{ id: item.id, cell }] : [];
  });
};

export const movedCells = (placed: readonly Placement[], moving: readonly string[], delta: Point, grid: IconGrid) => {
  const picked = new Set(moving);
  const taken = new Set(placed.filter(({ id }) => !picked.has(id)).map(({ cell }) => cellKey(cell)));
  let free = cellsOf(grid).filter((cell) => !taken.has(cellKey(cell)));
  return placed
    .filter(({ id }) => picked.has(id))
    .flatMap(({ id, cell }) => {
      const target = {
        column: cell.column + Math.round(delta.x / grid.width),
        row: cell.row + Math.round(delta.y / grid.height),
      };
      const next = nearestFree(free, target);
      if (!next) return [];
      free = free.filter((candidate) => candidate !== next);
      return [{ id, cell: next }];
    });
};
