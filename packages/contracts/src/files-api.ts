import { z } from "zod/v4";

/**
 * Studio v2 WS-9 Files API contract (spec 2787 F-1–F-3, "Zod modules").
 * Every JSON mutation is validated at the route boundary; list pages are
 * bounded with an opaque cursor.
 */

export const FILES_LIST_MAX_LIMIT = 500;
export const FILES_JSON_MUTATION_BODY_LIMIT = 64 * 1024;
/** `touch` may carry initial file content, so it keeps a larger (still bounded) body. */
export const FILES_TOUCH_BODY_LIMIT = 1024 * 1024;

export const FilesPathSchema = z.string().max(4096).refine((value) => !value.includes("\0"), "Invalid path");
const RequiredPathSchema = FilesPathSchema.refine((value) => value.length > 0, "path required");

export const FilesMkdirRequestSchema = z.object({ path: RequiredPathSchema }).strict();
export const FilesDuplicateRequestSchema = z.object({ path: RequiredPathSchema }).strict();
export const FilesRenameRequestSchema = z.object({ from: RequiredPathSchema, to: RequiredPathSchema }).strict();
export const FilesCopyRequestSchema = z.object({ from: RequiredPathSchema, to: RequiredPathSchema }).strict();
export const FilesTouchRequestSchema = z.object({
  path: RequiredPathSchema,
  content: z.string().max(FILES_TOUCH_BODY_LIMIT).optional(),
}).strict();

export const FilesListQuerySchema = z.object({
  path: FilesPathSchema.default(""),
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(FILES_LIST_MAX_LIMIT).optional(),
}).strict();

export const FileEntrySchema = z.object({
  name: z.string(),
  type: z.enum(["file", "directory"]),
  size: z.number().optional(),
  gitStatus: z.string().nullable(),
  changedCount: z.number().optional(),
  modified: z.string().optional(),
  created: z.string().optional(),
  mime: z.string().optional(),
  children: z.number().optional(),
});

export const FilesListPageSchema = z.object({
  path: z.string(),
  entries: z.array(FileEntrySchema),
  /** Present only on paged requests; null on the last page. */
  nextCursor: z.string().nullable().optional(),
});

export type FileEntry = z.infer<typeof FileEntrySchema>;
export type FilesListPage = z.infer<typeof FilesListPageSchema>;
export type FilesListQuery = z.infer<typeof FilesListQuerySchema>;

const CursorPayloadSchema = z.object({
  v: z.literal(3),
  p: z.string().regex(/^[0-9a-f]{16}$/),
  /** Names the listing this cursor pages through, so two clients paging one folder never share an order. */
  s: z.string().regex(/^[0-9a-f]{16}$/),
  offset: z.number().int().min(0).max(10_000_000),
}).strict();

/**
 * A short digest of the folder path (two FNV-1a 32-bit hashes over its UTF-8
 * bytes), so a cursor stays far under its 512-character limit for any path.
 * It only binds a cursor to its folder; it is not a security boundary.
 */
function pathDigest(path: string): string {
  let first = 0x811c9dc5;
  let second = 0x01000193 ^ 0x5bd1e995;
  for (const byte of new TextEncoder().encode(path)) {
    first = Math.imul(first ^ byte, 0x01000193) >>> 0;
    second = Math.imul(second ^ byte, 0x01000193) >>> 0;
  }
  return first.toString(16).padStart(8, "0") + second.toString(16).padStart(8, "0");
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  } catch (error: unknown) {
    if (error instanceof TypeError || (error instanceof Error && error.name === "InvalidCharacterError")) return null;
    throw error;
  }
}

export function encodeFilesListCursor(path: string, offset: number, snapshot: string): string {
  return toBase64Url(JSON.stringify({ v: 3, p: pathDigest(path), s: snapshot, offset }));
}

/** The snapshot and offset a cursor names, or null when it is malformed or was minted for another folder. */
export function decodeFilesListCursor(cursor: string, path: string): { offset: number; snapshot: string } | null {
  const text = fromBase64Url(cursor);
  if (text === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  const parsed = CursorPayloadSchema.safeParse(raw);
  if (!parsed.success || parsed.data.p !== pathDigest(path)) return null;
  return { offset: parsed.data.offset, snapshot: parsed.data.s };
}

/** F-6 versions (`files.versions.list|read|restore`, consumed by WS-10 Compare). */
export const FileVersionCommitSchema = z.string().regex(/^[0-9a-f]{7,40}$/);

export const FileVersionSchema = z.object({
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  message: z.string().max(512),
  date: z.string(),
  author: z.string().max(256),
}).strict();

/** `no_history` means the home has no version history at all, never an empty success. */
export const FileVersionsResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), path: z.string(), versions: z.array(FileVersionSchema).max(100) }).strict(),
  z.object({ status: z.literal("no_history"), path: z.string() }).strict(),
]);

export const FilesVersionsQuerySchema = z.object({
  path: RequiredPathSchema,
  limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();

export const FilesVersionRestoreRequestSchema = z.object({
  path: RequiredPathSchema,
  commit: FileVersionCommitSchema,
}).strict();

export const FilesVersionRestoreResponseSchema = z.object({
  ok: z.literal(true),
  /** The new commit the restore created, so a restore is itself undoable. */
  commit: z.string().regex(/^[0-9a-f]{40}$/),
}).strict();

export type FileVersion = z.infer<typeof FileVersionSchema>;
export type FileVersionsResponse = z.infer<typeof FileVersionsResponseSchema>;

/** F-17 `files.trash.list({ ext })`: an extension without the dot, e.g. `docx`. */
export const FilesTrashQuerySchema = z.object({
  ext: z.string().regex(/^[a-z0-9]{1,16}$/i).optional(),
}).strict();

/** One item in a computer's Trash (`GET /api/files/trash`). */
export const FilesTrashEntrySchema = z.object({
  entryId: z.string().max(64).optional(),
  name: z.string().min(1).max(4096),
  originalPath: z.string().min(1).max(4096),
  deletedAt: z.string().min(1).max(128),
  trashPath: z.string().min(1).max(4096),
  size: z.number().int().nonnegative().optional(),
  type: z.enum(["file", "directory"]),
});

export const FilesTrashListResponseSchema = z.object({
  entries: z.array(FilesTrashEntrySchema).max(10_000),
});

export type FilesTrashEntry = z.infer<typeof FilesTrashEntrySchema>;
export type FilesTrashListResponse = z.infer<typeof FilesTrashListResponseSchema>;

/** F-7 per-computer search results (the existing `/api/files/search` shape). */
export const FilesSearchResultSchema = z.object({
  query: z.string(),
  results: z.array(z.object({
    path: z.string(),
    name: z.string(),
    type: z.enum(["file", "directory"]),
    matches: z.array(z.object({ line: z.number().optional(), text: z.string(), type: z.enum(["name", "content"]) })),
  })).max(500),
  truncated: z.boolean(),
});
export type FilesSearchResult = z.infer<typeof FilesSearchResultSchema>;

/** F-16 project text search (Studio right panel, 3b.14). */
export const TEXT_SEARCH_MAX_MATCHES = 2_000;
export const TEXT_SEARCH_DEADLINE_MS = 3_000;
const BoolFlag = z.enum(["true", "false"]).optional().transform((value) => value === "true");
export const FilesTextSearchQuerySchema = z.object({
  q: z.string().min(1).max(500),
  path: FilesPathSchema.default(""),
  caseSensitive: BoolFlag,
  wholeWord: BoolFlag,
  regex: BoolFlag,
}).strict();
export const FilesTextSearchMatchSchema = z.object({
  line: z.number().int().min(1),
  text: z.string().max(600),
  /** [start, end) character offsets of each hit in `text`. */
  ranges: z.array(z.tuple([z.number().int().min(0), z.number().int().min(0)])).max(50),
});
export const FilesTextSearchResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    engine: z.enum(["ripgrep", "basic"]),
    files: z.array(z.object({ path: z.string(), matches: z.array(FilesTextSearchMatchSchema) })),
    total: z.number().int().min(0),
    truncated: z.boolean(),
    timedOut: z.boolean(),
  }),
  z.object({ status: z.literal("unavailable"), reason: z.enum(["regex_needs_ripgrep", "search_failed"]) }),
]);
export type FilesTextSearchResult = z.infer<typeof FilesTextSearchResultSchema>;
export type FilesTextSearchMatch = z.infer<typeof FilesTextSearchMatchSchema>;

/** F-1 / F-11 colour tags (Figma 36.1 sidebar, 36.6 Tags ›). */
export const FILE_TAGS = ["red", "orange", "yellow", "green", "blue", "purple", "gray"] as const;
export const FileTagSchema = z.enum(FILE_TAGS);
export type FileTag = z.infer<typeof FileTagSchema>;
export const FILE_TAGS_PER_OWNER = 10_000;
export const FILE_RECENTS_LIMIT = 200;

export const FilesTagSetRequestSchema = z.object({ path: RequiredPathSchema, tag: FileTagSchema, on: z.boolean() }).strict();
export const FilesTagsQuerySchema = z.union([
  z.object({ dir: FilesPathSchema }).strict(),
  z.object({ tag: FileTagSchema }).strict(),
]);
export const FilesTagsResponseSchema = z.object({
  tags: z.array(z.object({ path: z.string(), tag: FileTagSchema })).max(FILE_TAGS_PER_OWNER),
  truncated: z.boolean(),
}).strict();
export const FilesRecentRequestSchema = z.object({ path: RequiredPathSchema }).strict();
export const FilesRecentsResponseSchema = z.object({
  recents: z.array(z.object({ path: z.string(), openedAt: z.string() })).max(FILE_RECENTS_LIMIT),
}).strict();
export type FilesTagsResponse = z.infer<typeof FilesTagsResponseSchema>;
export type FilesRecentsResponse = z.infer<typeof FilesRecentsResponseSchema>;
