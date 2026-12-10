import { z } from "zod/v4";
import { StoreCreatorSchema, StoreIconSchema, StoreIncompatibilitySchema, StoreListingIdSchema, StoreServiceIdSchema, StoreSlugSchema, StoreVersionNumberSchema, StoreWorksWithSchema } from "./listing.js";

export const STORE_INSTALLED_PAGE_MAX = 100;

/** R-MY-2/R-MY-3: one row per Store app installed on this computer, read from its manifest. */
export const StoreInstalledAppSchema = z.strictObject({
  slug: StoreSlugSchema,
  listingId: StoreListingIdSchema,
  name: z.string().min(1).max(80),
  version: z.string().max(16),
  creator: StoreCreatorSchema,
  icon: StoreIconSchema,
  worksWith: z.array(StoreWorksWithSchema).max(8),
  /** Whether the app's effective access covers all declared actions, independent of connection readiness. */
  integrationGrants: z.array(z.strictObject({ id: StoreServiceIdSchema, granted: z.boolean() })).max(8).optional(),
  launchPath: z.string().max(512),
  firstParty: z.boolean(),
  /** On the kill list: the app does not open (its data is kept) until the listing is released. */
  quarantined: z.boolean().optional(),
  /**
   * The app's last install or update is not settled: the computer kept a checkpoint for it (the
   * commit of its tables is unconfirmed, or a rollback is unfinished) and may still take the app
   * or that version back. Present only then. Nothing may read the app's presence as "installed"
   * while this is set.
   */
  pendingPublication: z.literal(true).optional(),
  /** Figma 79.11 Last opened: null = never opened; absent = this computer doesn't report it. */
  lastOpenedAt: z.iso.datetime().nullable().optional(),
  /** Figma 79.11 Shared: empty = only the owner; absent = this computer doesn't report it. */
  sharedWith: z.array(z.strictObject({ name: z.string().min(1).max(80) })).max(8).optional(),
});
export type StoreInstalledApp =z.infer<typeof StoreInstalledAppSchema>;

export const StoreInstalledPageSchema = z.strictObject({
  items: z.array(StoreInstalledAppSchema).max(STORE_INSTALLED_PAGE_MAX),
  nextCursor: z.string().max(256).nullable(),
  computer: z.strictObject({ name: z.string().min(1).max(80) }),
});
export type StoreInstalledPage = z.infer<typeof StoreInstalledPageSchema>;

export const STORE_UPDATES_PAGE_MAX = 50;

export const StoreUpdateSchema = z.strictObject({
  slug: StoreSlugSchema,
  name: z.string().max(80),
  fromVersion: z.string().max(16),
  toVersion: z.string().max(16),
  edited: z.boolean(),
  newAccess: z.array(z.string().max(130)).max(128),
  /** The new release needs a newer Matrix than this computer runs: shown instead of Update. */
  incompatible: StoreIncompatibilitySchema.optional(),
  /**
   * The app's last install or update on this computer is not settled yet (the same state as
   * `pendingPublication` in My apps): it may still be kept or taken back, so this row is neither
   * "updated" nor an update to start. Asking for the update again asks for that decision first,
   * and answers `busy` while there is none. Absent once it is settled.
   */
  pending: z.literal(true).optional(),
});
export type StoreUpdate = z.infer<typeof StoreUpdateSchema>;

export const StoreUpdatesPageSchema = z.strictObject({
  items: z.array(StoreUpdateSchema).max(STORE_UPDATES_PAGE_MAX),
  /** Present when additional updates exist beyond the response limit. */
  incomplete: z.literal(true).optional(),
  /** Installed apps whose live release could not be read this time: not known to be up to date. */
  unchecked: z.number().int().min(1).max(100_000).optional(),
});
export type StoreUpdatesPage = z.infer<typeof StoreUpdatesPageSchema>;

/** How many listings one update-check lookup may name: one scan batch of installed apps. */
export const STORE_LISTING_LOOKUP_MAX = 50;

/** A computer asks for the live releases of the listings it has installed, in one request. */
export const StoreListingLookupRequestSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("lookup"), ids: z.array(StoreListingIdSchema).min(1).max(STORE_LISTING_LOOKUP_MAX) }),
]);
export type StoreListingLookupRequest = z.infer<typeof StoreListingLookupRequestSchema>;

/** What an update check needs from a listing's live release. */
export const StoreListingReleaseSchema = z.strictObject({
  id: StoreListingIdSchema,
  version: StoreVersionNumberSchema,
  worksWith: z.array(StoreWorksWithSchema).max(8),
  /** The oldest Matrix that runs this release; absent when it runs on any. */
  minMatrixVersion: StoreVersionNumberSchema.nullish(),
});
export type StoreListingRelease = z.infer<typeof StoreListingReleaseSchema>;

/** A listing that is not live and public has no entry: there is no release to offer. */
export const StoreListingLookupSchema = z.strictObject({
  items: z.array(StoreListingReleaseSchema).max(STORE_LISTING_LOOKUP_MAX),
});
export type StoreListingLookup = z.infer<typeof StoreListingLookupSchema>;

/** DELETE body (DELETE is a mutating endpoint: body-limited and validated). Data deletion lands with store_pending_drops. */
export const StoreUninstallSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("uninstall"), data: z.literal("keep") }),
]);
export type StoreUninstall = z.infer<typeof StoreUninstallSchema>;

const TrashPathSchema = z.string().regex(/^\.trash\/[0-9a-f-]{36}$/);

export const StoreUninstallResultSchema = z.strictObject({
  slug: StoreSlugSchema,
  undo: z.strictObject({ trashPath: TrashPathSchema, entryId: z.uuid(), expiresAt: z.iso.datetime() }),
});
export type StoreUninstallResult = z.infer<typeof StoreUninstallResultSchema>;

export const StoreRestoreSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("restore"), trashPath: TrashPathSchema, entryId: z.uuid() }),
]);
export type StoreRestore = z.infer<typeof StoreRestoreSchema>;

/** R-MY-4: Undo is offered for 5 s after an uninstall. */
export const STORE_UNDO_MS = 5_000;

/**
 * How long My apps and an app window wait before each check while an install or update is not
 * settled (`pendingPublication`, an update row's `pending`, a 409 `publication_pending`). After the
 * last one they stop and offer Check again, so a computer that takes long is not asked forever.
 */
export const STORE_PENDING_RECHECK_DELAYS_MS = [5_000, 10_000, 20_000, 40_000] as const;
