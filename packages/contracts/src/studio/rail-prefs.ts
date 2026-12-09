import { z } from "zod/v4";

/**
 * The signed-in owner's rail order and pins (D66, spec 2781 R7). One platform row per owner;
 * Web and Electron read the same row whichever computer is selected. Studio and More stay at the
 * top, Settings at the bottom, so no stored list may name them.
 */
export const STUDIO_MAX_RAIL_ITEMS = 32;
export const STUDIO_LOCKED_RAIL_ITEMS = ["studio", "more", "settings"] as const;

export const StudioRailItemIdSchema = z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9._-]*$/);
const RailIdListSchema = z.array(StudioRailItemIdSchema).max(STUDIO_MAX_RAIL_ITEMS);
const RevisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const StudioRailPrefsV1Schema = z.strictObject({
  version: z.literal(1),
  /** Pinned items in the owner's order. Items not named here follow in registry order. */
  order: RailIdListSchema,
  /** Items the owner unpinned. */
  hidden: RailIdListSchema,
  /** Preference revision, separate from any stream cursor. 0 means no row yet. */
  revision: RevisionSchema,
});
export type StudioRailPrefsV1 = z.infer<typeof StudioRailPrefsV1Schema>;

export const DEFAULT_STUDIO_RAIL_PREFS: StudioRailPrefsV1 = { version: 1, order: [], hidden: [], revision: 0 };

export const StudioRailGetInputSchema = z.strictObject({});

export const StudioRailSetInputSchema = z.strictObject({
  order: RailIdListSchema,
  hidden: RailIdListSchema,
  baseRevision: RevisionSchema,
});
export type StudioRailSetInput = z.infer<typeof StudioRailSetInputSchema>;

/** A committed write: the new revision. Sent after commit only; hosts refetch on it. */
export const StudioRailEventSchema = z.strictObject({ type: z.literal("studio.rail.changed"), revision: RevisionSchema });
export type StudioRailEvent = z.infer<typeof StudioRailEventSchema>;

export interface StudioRailLists { order: string[]; hidden: string[] }

const LOCKED = new Set<string>(STUDIO_LOCKED_RAIL_ITEMS);

/** Drops locked and duplicate ids; an id that is hidden is not also ordered. Used on read and on write. */
export function normalizeStudioRailLists(lists: { order: readonly string[]; hidden: readonly string[] }): StudioRailLists {
  const hidden = [...new Set(lists.hidden)].filter((id) => !LOCKED.has(id)).slice(0, STUDIO_MAX_RAIL_ITEMS);
  const hiddenSet = new Set(hidden);
  const order = [...new Set(lists.order)].filter((id) => !LOCKED.has(id) && !hiddenSet.has(id)).slice(0, STUDIO_MAX_RAIL_ITEMS);
  return { order, hidden };
}

export function isLockedRailItem(id: string): boolean {
  return LOCKED.has(id);
}
