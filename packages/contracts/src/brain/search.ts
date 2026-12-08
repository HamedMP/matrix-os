import { z } from "zod/v4";
import { BrainEtagSchema, BrainNotePathSchema } from "./vault.js";

export const BRAIN_SEARCH_QUERY_MAX = 500;
export const BRAIN_SEARCH_LIMIT_MAX = 50;

/** Result types search can cover. A type whose producer is not available is listed under `unavailable`, never faked. */
export const BrainSearchTypeSchema = z.enum(["note", "chat", "file", "app"]);
export type BrainSearchType = z.infer<typeof BrainSearchTypeSchema>;

export const BrainSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(BRAIN_SEARCH_QUERY_MAX),
  limit: z.coerce.number().int().min(1).max(BRAIN_SEARCH_LIMIT_MAX).default(20),
});

/** Highlighted snippet: plain text plus [start, end) ranges. The client renders text, never HTML. */
export const BrainSnippetSchema = z.object({
  text: z.string().max(2000),
  highlights: z.array(z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()])).max(32),
});
export type BrainSnippet = z.infer<typeof BrainSnippetSchema>;

export const BrainSearchResultSchema = z.object({
  id: z.string(),
  type: BrainSearchTypeSchema,
  title: z.string(),
  path: BrainNotePathSchema.nullable(),
  snippet: BrainSnippetSchema,
  occurredAt: z.iso.datetime(),
  source: z.object({ kind: z.string(), label: z.string(), computerName: z.string() }),
  /** For app results: the app that holds the row, so the result opens it. */
  appSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).optional(),
});
export type BrainSearchResult = z.infer<typeof BrainSearchResultSchema>;

export const BrainSearchGroupSchema = z.object({
  type: BrainSearchTypeSchema,
  /** Matches in this group (may exceed results.length). */
  total: z.number().int().nonnegative(),
  results: z.array(BrainSearchResultSchema).max(BRAIN_SEARCH_LIMIT_MAX),
});

export type BrainSearchGroup = z.infer<typeof BrainSearchGroupSchema>;

export const BrainSearchResponseSchema = z.object({
  query: z.string(),
  groups: z.array(BrainSearchGroupSchema),
  /** Items actually searched, per type. The header shows these true counts. */
  searched: z.record(z.string(), z.number().int().nonnegative()),
  unavailable: z.array(z.object({ type: BrainSearchTypeSchema, reason: z.enum(["not_connected", "offline", "not_built"]) })),
  durationMs: z.number().nonnegative(),
});
export type BrainSearchResponse = z.infer<typeof BrainSearchResponseSchema>;

export const BrainBacklinkSchema = z.object({
  path: BrainNotePathSchema,
  title: z.string(),
  snippet: BrainSnippetSchema,
  mentions: z.number().int().positive(),
});
export type BrainBacklink = z.infer<typeof BrainBacklinkSchema>;

export const BrainBacklinksSchema = z.object({
  path: BrainNotePathSchema,
  linked: z.array(BrainBacklinkSchema).max(200),
  unlinked: z.array(BrainBacklinkSchema).max(200),
});
export type BrainBacklinks = z.infer<typeof BrainBacklinksSchema>;

/** "Link all" in one source note: wrap every unlinked mention of the target note, as one write. */
export const BrainLinkMentionsRequestSchema = z.object({
  sourcePath: BrainNotePathSchema,
  targetPath: BrainNotePathSchema,
  baseEtag: BrainEtagSchema,
});
export const BrainLinkMentionsResultSchema = z.object({
  sourcePath: BrainNotePathSchema,
  etag: BrainEtagSchema,
  linked: z.number().int().nonnegative(),
});
export type BrainLinkMentionsResult = z.infer<typeof BrainLinkMentionsResultSchema>;

export const BrainMoveNoteRequestSchema = z.object({
  from: BrainNotePathSchema,
  to: BrainNotePathSchema,
  baseEtag: BrainEtagSchema,
});
export const BrainMoveNoteResultSchema = z.object({
  from: BrainNotePathSchema,
  to: BrainNotePathSchema,
  /** Notes whose links were rewritten, and links rewritten in total. */
  rewrittenNotes: z.number().int().nonnegative(),
  rewrittenLinks: z.number().int().nonnegative(),
  /** Notes that changed concurrently and kept their old links. */
  skippedNotes: z.array(BrainNotePathSchema).max(200),
  /** Ambiguous written targets preserved for the owner to resolve. */
  ambiguousLinks: z.array(z.object({ path: BrainNotePathSchema, target: z.string().max(300) })).max(200).optional(),
  /** More notes linked here than one rename rewrites (10,000) or than skippedNotes can list. */
  rewriteTruncated: z.boolean().optional(),
});
export type BrainMoveNoteResult = z.infer<typeof BrainMoveNoteResultSchema>;

export const BrainIndexStateSchema = z.object({
  mode: z.enum(["native", "polling", "off"]),
  indexed: z.number().int().nonnegative(),
  limitReached: z.boolean(),
});
export type BrainIndexState = z.infer<typeof BrainIndexStateSchema>;
