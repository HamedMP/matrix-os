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

export const DesktopExtrasSchema = z.object({
  schemaVersion: z.literal(1),
  folders: z.array(DesktopFolderSchema).max(DESKTOP_EXTRAS_LIMITS.folders),
  // Aliases arrive in A2; the slot exists so the column shape is stable.
  aliases: z.array(z.never()).max(0),
  preferences: DesktopPreferencesSchema,
  iconMeta: z.record(PathSchema, DesktopIconMetaSchema)
    .refine((value) => Object.keys(value).length <= DESKTOP_EXTRAS_LIMITS.iconMeta, "Too many icon records"),
}).strict();

export const DesktopExtrasPatchSchema = z.object({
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
    preferences: { ...extras.preferences, ...(patch.preferences ?? {}) },
    iconMeta,
  });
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
