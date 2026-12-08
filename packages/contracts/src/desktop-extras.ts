import { z } from "zod/v4";
import {
  OS_VIEW_DESKTOP_GRID,
  OsViewDesktopIconSchema,
  OsViewDocumentSchema,
  OsViewStatePatchSchema,
  tidyOsViewDesktopIcons,
  type OsViewDesktopBounds,
  type OsViewDesktopIcon,
} from "#os-view";

/**
 * Studio v2 WS-9 Desktop data that never enters the strict v1 `document`
 * (spec 2787 "Data model"): old clients never ask for it, so it lives in its
 * own `desktop_extras` column and shares the document's revision.
 */

export const WS9_FLAGS = Object.freeze({
  umbrella: "studio_v2",
  workstream: "studio_v2_ws9",
  routedBrowserKill: "ws9_routed_browser_kill",
  fileTransferKill: "ws9_file_transfer_kill",
});

export const DESKTOP_EXTRAS_LIMITS = Object.freeze({
  folders: 64,
  folderItems: 64,
  aliases: 128,
  iconMeta: 512,
  nameLength: 64,
});

export const DESKTOP_SORT_KEYS = ["name", "kind", "dateAdded", "dateOpened"] as const;
export type DesktopSortKey = (typeof DESKTOP_SORT_KEYS)[number];
export const DESKTOP_ICON_SIZES = ["s", "m", "l"] as const;
export type DesktopIconSize = (typeof DESKTOP_ICON_SIZES)[number];

const PathSchema = z.string().min(1).max(2048);
const TimestampSchema = z.string().datetime();
const CoordinateSchema = z.number().finite().min(-16_384).max(16_384);

export const DesktopPreferencesSchema = z.object({
  sortBy: z.enum(DESKTOP_SORT_KEYS).nullable(),
  iconSize: z.enum(DESKTOP_ICON_SIZES),
  showIcons: z.boolean(),
  nothingOpenHintDismissed: z.boolean(),
}).strict();

export const DesktopIconMetaSchema = z.object({
  addedAt: TimestampSchema,
  openedAt: TimestampSchema.optional(),
  badge: z.literal("new").optional(),
}).strict();

export const DesktopFolderIdSchema = z.string().regex(/^osvf_[0-9a-f]{32}$/);

export const DesktopFolderSchema = z.object({
  folderId: DesktopFolderIdSchema,
  name: z.string().min(1).max(DESKTOP_EXTRAS_LIMITS.nameLength),
  items: z.array(PathSchema).max(DESKTOP_EXTRAS_LIMITS.folderItems),
  x: CoordinateSchema,
  y: CoordinateSchema,
}).strict();

export const DesktopAliasIdSchema = z.string().regex(/^osva_[0-9a-f]{32}$/);

/** WS-3 `StudioComputerIdSchema` forms: `local`, `ssh:<name>`, `computer:<slot>`. */
// swarm-stub: StudioComputerIdSchema from WS-3 (@matrix-os/contracts/studio).
export const DesktopComputerIdSchema = z.string().regex(/^(local|ssh:[A-Za-z0-9][A-Za-z0-9._-]{0,62}|computer:[a-z0-9][a-z0-9-]{0,62})$/);

/** A home-relative folder path: no absolute paths, no `.`/`..` segments, no NUL. */
export const DesktopAliasPathSchema = z.string().min(1).max(1024).refine((value) => {
  if (value.startsWith("/") || value.includes("\\") || value.includes("\0")) return false;
  return value.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}, "Invalid folder path");

export const DesktopAliasTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("files-folder"), computerId: DesktopComputerIdSchema, path: DesktopAliasPathSchema }).strict(),
  z.object({ kind: z.literal("project"), computerId: DesktopComputerIdSchema, projectId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/) }).strict(),
]);

export const DesktopAliasSchema = z.object({
  aliasId: DesktopAliasIdSchema,
  name: z.string().min(1).max(DESKTOP_EXTRAS_LIMITS.nameLength),
  target: DesktopAliasTargetSchema,
  x: CoordinateSchema,
  y: CoordinateSchema,
  inDock: z.boolean(),
}).strict();

export const DesktopExtrasSchema = z.object({
  schemaVersion: z.literal(1),
  folders: z.array(DesktopFolderSchema).max(DESKTOP_EXTRAS_LIMITS.folders)
    .refine((folders) => new Set(folders.map((folder) => folder.folderId)).size === folders.length, "Duplicate folder"),
  aliases: z.array(DesktopAliasSchema).max(DESKTOP_EXTRAS_LIMITS.aliases)
    .refine((aliases) => new Set(aliases.map((alias) => alias.aliasId)).size === aliases.length, "Duplicate alias"),
  preferences: DesktopPreferencesSchema,
  iconMeta: z.record(PathSchema, DesktopIconMetaSchema)
    .refine((value) => Object.keys(value).length <= DESKTOP_EXTRAS_LIMITS.iconMeta, "Too many icon records"),
}).strict();

export const DesktopExtrasPatchSchema = z.object({
  /** The whole folder list (≤ 64). Writers rebuild it from the latest revision on a 409. */
  folders: DesktopExtrasSchema.shape.folders.optional(),
  aliases: DesktopExtrasSchema.shape.aliases.optional(),
  preferences: DesktopPreferencesSchema.partial().strict()
    .refine((value) => Object.keys(value).length > 0, "Preferences patch cannot be empty").optional(),
  /** `null` removes a record; any other value replaces it. */
  iconMeta: z.record(PathSchema, DesktopIconMetaSchema.nullable())
    .refine((value) => Object.keys(value).length > 0 && Object.keys(value).length <= DESKTOP_EXTRAS_LIMITS.iconMeta, "Icon meta patch must name 1-512 paths")
    .optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Desktop extras patch cannot be empty");

/** `PATCH /api/os-view-state` body that may carry `patch.desktopExtras` (v1 fields stay optional). */
export const PatchOsViewStateWithExtrasRequestSchema = z.object({
  baseRevision: z.number().int().min(1),
  mutationId: z.string().regex(/^osvm_[a-f0-9]{32}$/),
  patch: z.object({
    apps: OsViewStatePatchSchema.shape.apps,
    pinnedApps: OsViewStatePatchSchema.shape.pinnedApps,
    desktop: OsViewStatePatchSchema.shape.desktop,
    canvas: OsViewStatePatchSchema.shape.canvas,
    desktopExtras: DesktopExtrasPatchSchema.optional(),
  }).strict().refine((value) => Object.keys(value).length > 0, "Patch cannot be empty"),
}).strict();

export const OsViewStateWithExtrasResponseSchema = z.object({
  revision: z.number().int().min(1),
  document: OsViewDocumentSchema,
  desktopExtras: DesktopExtrasSchema,
  updatedAt: z.string().datetime(),
}).strict();

export type DesktopPreferences = z.infer<typeof DesktopPreferencesSchema>;
export type DesktopIconMeta = z.infer<typeof DesktopIconMetaSchema>;
export type DesktopFolder = z.infer<typeof DesktopFolderSchema>;
export type DesktopAlias = z.infer<typeof DesktopAliasSchema>;
export type DesktopAliasTarget = z.infer<typeof DesktopAliasTargetSchema>;
export type DesktopExtras = z.infer<typeof DesktopExtrasSchema>;
export type DesktopExtrasPatch = z.infer<typeof DesktopExtrasPatchSchema>;
export type PatchOsViewStateWithExtrasRequest = z.infer<typeof PatchOsViewStateWithExtrasRequestSchema>;
export type OsViewStateWithExtrasResponse = z.infer<typeof OsViewStateWithExtrasResponseSchema>;

export function createDefaultDesktopExtras(): DesktopExtras {
  return {
    schemaVersion: 1,
    folders: [],
    aliases: [],
    preferences: { sortBy: null, iconSize: "m", showIcons: true, nothingOpenHintDismissed: false },
    iconMeta: {},
  };
}

/** Reads a stored column value; anything unreadable becomes the defaults instead of failing the Desktop. */
export function parseStoredDesktopExtras(value: unknown): DesktopExtras {
  const defaults = createDefaultDesktopExtras();
  if (value === null || typeof value !== "object" || Array.isArray(value)) return defaults;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length === 0) return defaults;
  const parsed = DesktopExtrasSchema.safeParse({
    ...defaults,
    ...record,
    preferences: { ...defaults.preferences, ...(typeof record.preferences === "object" && record.preferences !== null ? record.preferences : {}) },
  });
  return parsed.success ? parsed.data : defaults;
}

export function mergeDesktopExtrasPatch(extras: DesktopExtras, patch: DesktopExtrasPatch): DesktopExtras {
  const iconMeta = { ...extras.iconMeta };
  for (const [path, meta] of Object.entries(patch.iconMeta ?? {})) {
    if (meta === null) delete iconMeta[path];
    else iconMeta[path] = meta;
  }
  return DesktopExtrasSchema.parse({
    ...extras,
    ...(patch.folders ? { folders: patch.folders } : {}),
    ...(patch.aliases ? { aliases: patch.aliases } : {}),
    preferences: { ...extras.preferences, ...(patch.preferences ?? {}) },
    iconMeta,
  });
}

/** Folder membership wins over a Desktop icon: an app in a folder is drawn once, in the folder. */
export function desktopIconsOutsideFolders<T extends { path: string }>(
  icons: readonly T[],
  folders: readonly DesktopFolder[],
): T[] {
  const inFolders = new Set(folders.flatMap((folder) => folder.items));
  return icons.filter((icon) => !inFolders.has(icon.path));
}

/**
 * The folder whose tile is under a drop point. The tile accepts a drop up to
 * `tolerance` px outside its edge (quality bar §8, coyote time).
 */
export function desktopFolderAtPoint(
  folders: readonly DesktopFolder[],
  point: { x: number; y: number },
  tolerance = 10,
): DesktopFolder | null {
  const size = OS_VIEW_DESKTOP_GRID.iconWidth;
  let best: { folder: DesktopFolder; distance: number } | null = null;
  for (const folder of folders) {
    const inside = point.x >= folder.x - tolerance && point.x <= folder.x + size + tolerance
      && point.y >= folder.y - tolerance && point.y <= folder.y + size + tolerance;
    if (!inside) continue;
    const distance = (point.x - folder.x) ** 2 + (point.y - folder.y) ** 2;
    if (!best || distance < best.distance) best = { folder, distance };
  }
  return best?.folder ?? null;
}

/** Puts `path` into `folderId` (and out of every other folder). Returns null when nothing changes or the folder is full. */
export function moveAppIntoDesktopFolder(
  folders: readonly DesktopFolder[],
  folderId: string,
  path: string,
): DesktopFolder[] | null {
  const target = folders.find((folder) => folder.folderId === folderId);
  if (!target || target.items.includes(path)) return null;
  if (target.items.length >= DESKTOP_EXTRAS_LIMITS.folderItems) return null;
  return folders.map((folder) => folder.folderId === folderId
    ? { ...folder, items: [...folder.items, path] }
    : { ...folder, items: folder.items.filter((item) => item !== path) });
}

export function removeAppFromDesktopFolders(folders: readonly DesktopFolder[], path: string): DesktopFolder[] {
  return folders.map((folder) => ({ ...folder, items: folder.items.filter((item) => item !== path) }));
}

/** The 52 px folder tile shows 2×2 minis for up to 4 apps and 3×3 for 5 or more (D-5). */
export function desktopFolderPreview(items: readonly string[]): { columns: 0 | 2 | 3; shown: string[] } {
  if (items.length === 0) return { columns: 0, shown: [] };
  if (items.length <= 4) return { columns: 2, shown: items.slice(0, 4) };
  return { columns: 3, shown: items.slice(0, 9) };
}

export interface DesktopSortEntry {
  path: string;
  name: string;
  kind: string;
}

function compareText(left: string, right: string): number {
  return left.localeCompare(right, undefined, { sensitivity: "base", numeric: true });
}

function timestamp(value: string | undefined): number {
  return value ? Date.parse(value) : Number.NEGATIVE_INFINITY;
}

/** The icon order a sort key produces. Ties fall back to the name, then the path, so it is deterministic. */
export function orderDesktopIconPaths(
  entries: readonly DesktopSortEntry[],
  sortBy: DesktopSortKey,
  iconMeta: DesktopExtras["iconMeta"],
): string[] {
  const byName = (left: DesktopSortEntry, right: DesktopSortEntry) =>
    compareText(left.name, right.name) || (left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const sorted = [...entries].sort((left, right) => {
    switch (sortBy) {
      case "name":
        return byName(left, right);
      case "kind":
        return compareText(left.kind, right.kind) || byName(left, right);
      case "dateAdded":
        return timestamp(iconMeta[right.path]?.addedAt) - timestamp(iconMeta[left.path]?.addedAt) || byName(left, right);
      case "dateOpened":
        return timestamp(iconMeta[right.path]?.openedAt) - timestamp(iconMeta[left.path]?.openedAt) || byName(left, right);
      default: {
        const exhaustive: never = sortBy;
        return exhaustive;
      }
    }
  });
  return sorted.map((entry) => entry.path);
}

/**
 * Lays the given icons out on the grid in `orderedPaths` order (column by column),
 * in one pass, so a sort is a single persisted patch. Icons not named keep their
 * relative order after the named ones.
 */
export function arrangeDesktopIconsInOrder(
  icons: readonly OsViewDesktopIcon[],
  orderedPaths: readonly string[],
  bounds: OsViewDesktopBounds,
): OsViewDesktopIcon[] {
  const rank = new Map(orderedPaths.map((path, index) => [path, index]));
  const ordered = [...icons].sort((left, right) =>
    (rank.get(left.path) ?? orderedPaths.length) - (rank.get(right.path) ?? orderedPaths.length));
  // One column in the wanted order: tidy then fills columns top to bottom, left to right.
  const stacked = ordered.map((icon, index) => OsViewDesktopIconSchema.parse({
    ...icon,
    x: OS_VIEW_DESKTOP_GRID.startX,
    y: Math.min(16_384, OS_VIEW_DESKTOP_GRID.startY + index),
  }));
  return tidyOsViewDesktopIcons(stacked, bounds);
}

/** One favorites record set for the Desktop and WS-3's Studio sidebar (D-8). */
export type DesktopFavorite =
  | { kind: "folder"; id: string; name: string; items: string[] }
  | { kind: "alias"; id: string; name: string; target: DesktopAliasTarget };

export function desktopFavorites(extras: DesktopExtras): DesktopFavorite[] {
  return [
    ...extras.folders.map((folder) => ({ kind: "folder" as const, id: folder.folderId, name: folder.name, items: [...folder.items] })),
    ...extras.aliases.map((alias) => ({ kind: "alias" as const, id: alias.aliasId, name: alias.name, target: alias.target })),
  ];
}

/** `desktop.dock.pin|unpin` (D-22): the one writer over `document.pinnedApps`. Null when nothing changes. */
export function dockPinnedAppsAfter(pinnedApps: readonly string[], path: string, pinned: boolean): string[] | null {
  const has = pinnedApps.includes(path);
  if (pinned === has) return null;
  return pinned ? [...pinnedApps, path] : pinnedApps.filter((entry) => entry !== path);
}
