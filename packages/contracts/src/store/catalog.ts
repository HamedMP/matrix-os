import { z } from "zod/v4";
import { StoreCategoryIdSchema, StoreListingKindSchema, StoreListingSchema, StoreListingViewSchema, type StoreCategoryId, type StoreListing } from "./listing.js";

export const STORE_CATALOG_PAGE_MAX = 24;
export const STORE_CATALOG_MAX_PAGES = 10;

export const StoreCursorSchema = z.string().min(1).max(256).regex(/^[A-Za-z0-9_.-]+$/);

/** Platform catalog page: public live listings only. */
export const StoreCatalogPageSchema = z.strictObject({
  items: z.array(StoreListingSchema).max(STORE_CATALOG_PAGE_MAX),
  nextCursor: StoreCursorSchema.nullable(),
  asOf: z.iso.datetime(),
  stale: z.boolean(),
});
export type StoreCatalogPage = z.infer<typeof StoreCatalogPageSchema>;

export const StoreCatalogQuerySchema = z.strictObject({
  kind: StoreListingKindSchema.optional(),
  category: StoreCategoryIdSchema.optional(),
  sort: z.enum(["top", "new"]).optional(),
  cursor: StoreCursorSchema.optional(),
});
export type StoreCatalogQuery = z.infer<typeof StoreCatalogQuerySchema>;

/** The platform browse endpoint can page at a smaller size. */
export const StorePlatformCatalogQuerySchema = StoreCatalogQuerySchema.extend({
  limit: z.string().regex(/^\d{1,2}$/).transform(Number).pipe(z.int().min(1).max(STORE_CATALOG_PAGE_MAX)).optional(),
});
export type StorePlatformCatalogQuery = z.infer<typeof StorePlatformCatalogQuerySchema>;

const HOME_SECTION_MAX = 12;

/** One home section either loaded or failed on its own (R-BR / graceful degradation). */
const section = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("ok"), items: z.array(StoreListingViewSchema).max(HOME_SECTION_MAX) }),
  z.strictObject({ status: z.literal("error") }),
  /** Hidden on purpose: e.g. Made for you with an unknown inventory. Never rendered empty. */
  z.strictObject({ status: z.literal("hidden") }),
]);
export type StoreHomeSection = z.infer<typeof section>;

export const StoreHomeSchema = z.strictObject({
  featured: StoreListingViewSchema.nullable(),
  sections: z.strictObject({
    topApps: section,
    newThisWeek: section,
    madeByMatrix: section,
  }),
  /** Listings with integrations; the client picks Made for you from these with the live inventory (R-BR-2). */
  forYouCandidates: z.array(StoreListingViewSchema).max(64),
  asOf: z.iso.datetime(),
  stale: z.boolean(),
});
export type StoreHome = z.infer<typeof StoreHomeSchema>;

/** Gallery category strings (bundled app-gallery.json) to Store categories. */
const GALLERY_CATEGORY_MAP: Record<string, StoreCategoryId> = {
  money: "money", finance: "money",
  travel: "home-life", everyday: "home-life", food: "home-life", reflection: "home-life",
  planning: "work", knowledge: "work", operations: "work", people: "work", product: "engineering",
  customers: "sales", marketing: "sales",
  wellbeing: "health", health: "health",
  career: "learning", learning: "learning",
  games: "games",
};

export function storeCategoryForGalleryCategory(category: string): StoreCategoryId {
  return GALLERY_CATEGORY_MAP[category.trim().toLocaleLowerCase()] ?? "work";
}

export const FIRST_PARTY_LISTING_PREFIX = "matrix:";

export function firstPartyListingId(galleryId: string): string {
  return `${FIRST_PARTY_LISTING_PREFIX}${galleryId}`;
}

export function isFirstPartyListingId(id: string): boolean {
  return id.startsWith(FIRST_PARTY_LISTING_PREFIX);
}

/** Bundled gallery starters are "Made by Matrix" listings (R-BR-5). Pure; the epoch is supplied by the caller. */
export function firstPartyListingFromGalleryApp(app: {
  id: string; name: string; category: string; description: string; tagline: string; icon: string;
  accent: "forest" | "blue" | "amber" | "rose" | "violet" | "teal";
  services: readonly { id: string; name: string; actions: readonly string[]; optional?: boolean }[];
  highlights: readonly string[];
}, publishedAt: string): StoreListing {
  return StoreListingSchema.parse({
    id: firstPartyListingId(app.id),
    slug: app.id,
    kind: "app",
    name: app.name.slice(0, 40),
    tagline: app.tagline,
    description: app.description,
    category: storeCategoryForGalleryCategory(app.category),
    icon: { type: "system", slug: app.icon },
    accent: app.accent,
    creator: { kind: "matrix", name: "Matrix" },
    firstParty: true,
    version: "1.0.0",
    rating: { average: 0, count: 0 },
    installCount: 0,
    worksWith: app.services.map(s => ({ id: s.id, name: s.name, optional: s.optional === true, actions: [...s.actions] })),
    highlights: [...app.highlights],
    publishedAt,
    updatedAt: publishedAt,
  });
}
