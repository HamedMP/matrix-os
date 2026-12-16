/**
 * Publishing views, owner-made blocks and spaces (spec 2797 → Sharing and
 * publishing; Security → Auth matrix). Two destinations:
 *
 * - `link`: a matrix.page page, static HTML drawn from `public: true` sources
 *   only, refreshed at most hourly, at most 10 per owner.
 * - `gallery`: a package of specs, theme and owner-made block sources. Data
 *   never travels; every import is re-validated, loses its overrides and
 *   shows its risky scopes before install.
 *
 * Every publish needs a one-time token that only the host publish prompt
 * mints, so a compose turn or a view can prepare a publish but never send it.
 */
import { z } from "zod/v4";
import { OwnerBlockManifestSchema, OWNER_BLOCK_LIMITS } from "#blackboard/owner-block";
import { ComposerSettingsSchema, ThemeSchema } from "#blackboard/space";
import { ViewIdSchema } from "#blackboard/view";

export const PUBLISH_LIMITS = Object.freeze({
  pagesPerOwner: 10,
  /** matrix.page refreshes at most hourly. */
  minRefreshMinutes: 60,
  maxRefreshMinutes: 7 * 24 * 60,
  /** A gallery package, as stored and as imported. */
  packageBytes: 512 * 1024,
  spaceViews: 50,
  packageBlocks: 20,
  /** A publish token lives this long after the owner presses Publish. */
  tokenTtlMs: 5 * 60_000,
  /** Refresh pauses after this many failures in a row. */
  refreshFailures: 3,
});

export const PublicationIdSchema = z.string().regex(/^pub_[a-f0-9]{24}$/);
export const ListingIdSchema = z.string().regex(/^gal_[a-f0-9]{24}$/);
export const PublishTokenSchema = z.string().regex(/^pt_[a-f0-9]{32}$/);
export const PublishVisibilitySchema = z.enum(["link", "gallery"]);
export type PublishVisibility = z.infer<typeof PublishVisibilitySchema>;

const Confirm = { confirmToken: PublishTokenSchema.optional() };

export const PublishViewRequestSchema = z.strictObject({
  visibility: PublishVisibilitySchema,
  /** The spec travels, never the owner's data; a page shows `public: true` sources only. */
  includeData: z.literal(false).optional(),
  refreshMinutes: z.int().min(PUBLISH_LIMITS.minRefreshMinutes).max(PUBLISH_LIMITS.maxRefreshMinutes).optional(),
  ...Confirm,
});
export const PublishGalleryRequestSchema = z.strictObject({ visibility: z.literal("gallery"), ...Confirm });

export const OwnerBlockPackageSchema = z.strictObject({
  manifest: OwnerBlockManifestSchema,
  source: z.string().min(1).max(OWNER_BLOCK_LIMITS.sourceBytes),
});
export type OwnerBlockPackage = z.infer<typeof OwnerBlockPackageSchema>;

/** A view as it travels: untrusted until the importer's validator has parsed and checked it. */
const ViewPayloadSchema = z.record(z.string().max(40), z.unknown());

export const GalleryPackageSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("view"), view: ViewPayloadSchema, blocks: z.array(OwnerBlockPackageSchema).max(PUBLISH_LIMITS.packageBlocks) }),
  z.strictObject({
    kind: z.literal("space"),
    theme: ThemeSchema,
    composer: ComposerSettingsSchema,
    home: ViewIdSchema.nullable(),
    views: z.array(ViewPayloadSchema).min(1).max(PUBLISH_LIMITS.spaceViews),
    blocks: z.array(OwnerBlockPackageSchema).max(PUBLISH_LIMITS.packageBlocks),
  }),
  z.strictObject({ kind: z.literal("block"), block: OwnerBlockPackageSchema }),
]);
export type GalleryPackage = z.infer<typeof GalleryPackageSchema>;

export interface PublicationSummary {
  id: string;
  kind: "view" | "space" | "block";
  target: string;
  visibility: PublishVisibility;
  status: "live" | "paused" | "taken_down";
  url: string;
  refreshMinutes: number | null;
  createdAt: string;
}
