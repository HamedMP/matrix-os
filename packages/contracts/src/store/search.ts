import { z } from "zod/v4";
import { StoreCatalogPageSchema, StoreCursorSchema } from "./catalog.js";
import { StoreCategoryIdSchema, StoreListingViewSchema, StoreServiceIdSchema, storeCategoryLabel, type StoreListing } from "./listing.js";

export const STORE_SEARCH_MAX_CHARS = 100;
export const STORE_SEARCH_MAX_WORKS_WITH = 8;

const WorksWithParamSchema = z.string().max(400).transform(value => value.split(",").map(v => v.trim()).filter(Boolean))
  .pipe(z.array(StoreServiceIdSchema).max(STORE_SEARCH_MAX_WORKS_WITH));

/**
 * R-BR-6/R-BR-7 route boundary: q ≤ 100 chars, ≤ 8 works-with ids, opaque cursor ≤ 256.
 *
 * `q` may be empty (or absent, read as empty) when `category` or `worksWith` is given: a
 * filter-only search, which matches every listing inside the filters (Discover's Works with and
 * Category chips send the id, never the label as text). With no text and no filter there is
 * nothing to search for, and the query is invalid.
 */
export const StoreSearchQuerySchema = z.strictObject({
  q: z.string().trim().max(STORE_SEARCH_MAX_CHARS).default(""),
  category: StoreCategoryIdSchema.optional(),
  worksWith: WorksWithParamSchema.optional(),
  orgOnly: z.enum(["1", "0"]).optional(),
  /** "any": any-term prefix match, used for Close matches (R-BR-9). A filter-only search is always "all". */
  match: z.enum(["all", "any"]).optional(),
  cursor: StoreCursorSchema.optional(),
}).refine(query => query.q.length > 0 || query.category !== undefined || (query.worksWith?.length ?? 0) > 0);
export type StoreSearchQuery = z.infer<typeof StoreSearchQuerySchema>;

export const STORE_MATCH_FIELDS = ["name", "tagline", "description", "category", "integrations"] as const;
export type StoreMatchField = (typeof STORE_MATCH_FIELDS)[number];

/** A filter-only search has no terms to match: a listing inside the filters matched on the filtered fields. */
export function storeFilterMatchFields(query: Pick<StoreSearchQuery, "category" | "worksWith">): StoreMatchField[] {
  return [...(query.category ? ["category" as const] : []), ...(query.worksWith?.length ? ["integrations" as const] : [])];
}

export const StoreSearchPageSchema = StoreCatalogPageSchema.extend({
  items: z.array(z.strictObject({ listing: StoreListingViewSchema, matched: z.array(z.enum(STORE_MATCH_FIELDS)).max(5) })).max(24),
  match: z.enum(["all", "any"]),
  /**
   * The Store platform did not answer, so `items` holds only what was found before that. An empty
   * incomplete page is not "nothing matches": the caller offers a retry.
   */
  incomplete: z.boolean().optional(),
});
export type StoreSearchPage = z.infer<typeof StoreSearchPageSchema>;

/** Lower-case word terms, at most 8; anything else in the query is ignored. */
export function storeSearchTerms(q: string): string[] {
  return [...new Set(q.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(term => term.length > 0))].slice(0, 8);
}

function fieldText(listing: Pick<StoreListing, "name" | "tagline" | "description" | "category" | "worksWith">): Record<StoreMatchField, string> {
  return {
    name: listing.name, tagline: listing.tagline, description: listing.description,
    category: storeCategoryLabel(listing.category), integrations: listing.worksWith.map(s => s.name).join(" "),
  };
}

function words(text: string): string[] {
  return text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/**
 * Which fields a listing matches (R-BR-6 information scent) and whether it matches at all:
 * "all" needs every term to prefix a word somewhere; "any" (Close matches) needs one.
 * Returns null for no match. Scores rank name hits first.
 */
export function matchStoreListing(listing: Pick<StoreListing, "name" | "tagline" | "description" | "category" | "worksWith">, terms: readonly string[], mode: "all" | "any"): { matched: StoreMatchField[]; score: number } | null {
  if (terms.length === 0) return null;
  const fields = fieldText(listing);
  const byField = STORE_MATCH_FIELDS.map(field => ({ field, words: words(fields[field]) }));
  const termHits = terms.map(term => byField.filter(f => f.words.some(w => w.startsWith(term))).map(f => f.field));
  const ok = mode === "all" ? termHits.every(hits => hits.length > 0) : termHits.some(hits => hits.length > 0);
  if (!ok) return null;
  const matched = STORE_MATCH_FIELDS.filter(field => termHits.some(hits => hits.includes(field)));
  const weight: Record<StoreMatchField, number> = { name: 8, integrations: 4, category: 3, tagline: 2, description: 1 };
  const score = termHits.reduce((sum, hits) => sum + hits.reduce((s, field) => s + weight[field], 0), 0);
  return { matched, score };
}
