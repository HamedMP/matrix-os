import { z } from "zod/v4";
import { isReservedAppBridgeIdentity } from "../app-gallery-bridge-policy.js";

/** Spec 2786 R-BR-1: the eight Store categories, in display order. */
export const STORE_CATEGORIES = [
  { id: "work", label: "Work" },
  { id: "money", label: "Money" },
  { id: "sales", label: "Sales" },
  { id: "engineering", label: "Engineering" },
  { id: "home-life", label: "Home & life" },
  { id: "health", label: "Health" },
  { id: "learning", label: "Learning" },
  { id: "games", label: "Games" },
] as const;

export type StoreCategoryId = (typeof STORE_CATEGORIES)[number]["id"];
export const StoreCategoryIdSchema = z.enum(STORE_CATEGORIES.map(c => c.id) as [StoreCategoryId, ...StoreCategoryId[]]);

export function storeCategoryLabel(id: StoreCategoryId): string {
  return STORE_CATEGORIES.find(c => c.id === id)?.label ?? id;
}

/** Interfaces 2780: listings carry a kind; non-app installs delegate to their owner op. */
export const STORE_LISTING_KINDS = ["app", "view", "theme", "rabbit_template"] as const;
export const StoreListingKindSchema = z.enum(STORE_LISTING_KINDS);
export type StoreListingKind = z.infer<typeof StoreListingKindSchema>;

export const StoreListingIdSchema = z.string().regex(/^[a-z0-9][a-z0-9:_-]{0,95}$/);
export const StoreSlugSchema = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
/**
 * Slugs no computer installs a community app under, so no listing is published with one:
 * - a bundled starter's or a system app's name (the app bridges give those names more access);
 * - PostgreSQL's own schema names (an app's slug names its storage).
 * One rule for the publish list on the computer and for submission and promotion on the
 * platform; installCommunityApp refuses the same names.
 */
export function isReservedStoreSlug(slug: string): boolean {
  return slug === "public" || slug === "information_schema" || slug.startsWith("pg_") || isReservedAppBridgeIdentity(slug);
}

/**
 * How a share link reaches the Store. The platform resolves `/store/listing/<id>` for a live
 * public listing and sends the browser to the app with the id in the `store` query parameter
 * and in a cookie of 30 minutes (sign-in and choosing a computer drop the query). The shell
 * reads either one once, removes both, and opens the Store on that listing.
 */
export const STORE_LINK_PARAM = "store";
export const STORE_LINK_COOKIE = "matrix_store_link";
export const STORE_LINK_MAX_AGE_SECONDS = 30 * 60;

/**
 * The listing id a share link left on this page: from `location.search`, else from
 * `document.cookie`. Only a well-formed listing id is returned; it is a public id, and the
 * Store still decides whether there is such a listing.
 */
export function storeLinkListingId(search: string, cookie: string): string | null {
  const candidates = [new URLSearchParams(search).get(STORE_LINK_PARAM)];
  for (const part of cookie.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name !== STORE_LINK_COOKIE) continue;
    try { candidates.push(decodeURIComponent(value.join("="))); }
    catch (error) { if (!(error instanceof URIError)) throw error; }
  }
  return candidates.find((candidate): candidate is string => candidate !== null && StoreListingIdSchema.safeParse(candidate).success) ?? null;
}
export const StoreServiceIdSchema = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/);
export const StoreVersionNumberSchema = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/);

const text = (max: number) => z.string().trim().min(1).max(max);

export const StoreCreatorSchema = z.strictObject({
  kind: z.enum(["person", "org", "matrix"]),
  name: text(80),
  handle: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).optional(),
  appCount: z.number().int().min(0).max(100_000).optional(),
});
export type StoreCreator = z.infer<typeof StoreCreatorSchema>;

export const StoreWorksWithSchema = z.strictObject({
  id: StoreServiceIdSchema,
  name: text(60),
  optional: z.boolean(),
  actions: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)).max(16),
});
export type StoreWorksWith = z.infer<typeof StoreWorksWithSchema>;

/** Integration state for the target computer (R-BR-3); `unknown` when the inventory could not be read. */
export const StoreIntegrationStateSchema = z.enum(["connected", "needs_connecting", "optional", "failed", "unknown"]);
export type StoreIntegrationState = z.infer<typeof StoreIntegrationStateSchema>;

export const StoreIconSchema = z.discriminatedUnion("type", [
  /** A shipped OS icon resolved through /icons/{slug}.png. */
  z.strictObject({ type: z.literal("system"), slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/) }),
  /** A creator upload served from the listing artifact by sha256. */
  z.strictObject({ type: z.literal("artifact"), sha256: z.string().regex(/^[a-f0-9]{64}$/) }),
]);
export type StoreIcon = z.infer<typeof StoreIconSchema>;

export const StoreListingSchema = z.strictObject({
  id: StoreListingIdSchema,
  slug: StoreSlugSchema,
  kind: StoreListingKindSchema,
  name: text(40),
  tagline: text(100),
  description: text(2000),
  category: StoreCategoryIdSchema,
  icon: StoreIconSchema,
  accent: z.enum(["forest", "blue", "amber", "rose", "violet", "teal"]).optional(),
  creator: StoreCreatorSchema,
  firstParty: z.boolean(),
  version: StoreVersionNumberSchema,
  rating: z.strictObject({ average: z.number().min(0).max(5), count: z.number().int().min(0) }),
  installCount: z.number().int().min(0),
  worksWith: z.array(StoreWorksWithSchema).max(8),
  highlights: z.array(text(100)).max(4),
  /** When the listing was first published. Not the date of the release it serves now: that is `releasedAt`. */
  publishedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /**
   * When the live release (`version`) was published: the decision that made it live. On every
   * listing the platform serves (browse, search and detail). Absent on a listing the computer
   * builds itself (a bundled starter the platform was not asked about): show no release date then.
   */
  releasedAt: z.iso.datetime().optional(),
  /**
   * The listing's canonical public link, issued by the platform and unique across publishers (two
   * publishers can use one slug). Share uses it as given. Absent when the platform was not asked.
   */
  permalink: z.url({ protocol: /^https?$/ }).max(300).optional(),
  /**
   * The live release's minimum Matrix version, on every listing the platform serves (browse,
   * search and detail). The computer turns it into `incompatible` for itself (R-ER-4) and does not
   * pass it on to the Store UI. Absent or null: the release runs on any Matrix.
   */
  minMatrixVersion: StoreVersionNumberSchema.nullish(),
});
export type StoreListing = z.infer<typeof StoreListingSchema>;

/** Platform listing detail: the same listing (its install requirement is `minMatrixVersion`). */
export const StoreListingDetailSchema = StoreListingSchema;
export type StoreListingDetail = z.infer<typeof StoreListingDetailSchema>;

/** R-ER-4: a release needs a newer Matrix than this computer runs. */
export const StoreIncompatibilitySchema = z.strictObject({ minVersion: z.string().max(40), currentVersion: z.string().max(40) });
export type StoreIncompatibility = z.infer<typeof StoreIncompatibilitySchema>;

/**
 * A listing as seen from one computer: its install state. Integration states are derived on the
 * client from the live inventory (`deriveStoreIntegrationStates`), so they are never cached stale.
 */
export const StoreListingViewSchema = StoreListingSchema.extend({
  installed: z.boolean(),
  launchPath: z.string().max(512).optional(),
  /** On home, browse, search and detail: the live release cannot be installed on this computer yet (no Get). */
  incompatible: StoreIncompatibilitySchema.optional(),
});
export type StoreListingView = z.infer<typeof StoreListingViewSchema>;
