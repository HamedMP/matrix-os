import { z } from "zod/v4";

/** The vault is `~/brain`; every path here is relative to it. */
export const BRAIN_VAULT_DIR = "brain";
export const BRAIN_VAULT_FOLDERS = ["Daily", "People", "Projects", "Areas", "Inbox", "Templates"] as const;
export const BRAIN_NOTE_MAX_BYTES = 1024 * 1024;
export const BRAIN_PATH_MAX_BYTES = 1024;
export const BRAIN_SEGMENT_MAX_BYTES = 255;
export const BRAIN_TREE_PAGE_MAX = 500;
export const BRAIN_UNDO_WINDOW_MS = 5_000;

const encoder = new TextEncoder();
const byteLength = (value: string) => encoder.encode(value).byteLength;

/** One folder or file name: no separators, no control characters, no leading dot. */
const SEGMENT = /^[^/\\\u0000-\u001f\u007f]+$/;

function validSegments(value: string): boolean {
  const segments = value.split("/");
  return segments.every((segment) => segment.length > 0
    && segment !== "." && segment !== ".."
    && !segment.startsWith(".")
    && segment.trim() === segment
    && SEGMENT.test(segment)
    && byteLength(segment) <= BRAIN_SEGMENT_MAX_BYTES);
}

/** A folder inside the vault ("" is the vault root). */
export const BrainFolderPathSchema = z.string()
  .refine((value) => value === "" || (byteLength(value) <= BRAIN_PATH_MAX_BYTES && validSegments(value)), "invalid folder");

/** A Markdown note inside the vault, e.g. `Projects/Launch.md`. */
export const BrainNotePathSchema = z.string()
  .min(4)
  .refine((value) => byteLength(value) <= BRAIN_PATH_MAX_BYTES, "path too long")
  .refine((value) => value.toLowerCase().endsWith(".md") && value.length > 3, "notes are .md files")
  .refine(validSegments, "invalid path");
export type BrainNotePath = z.infer<typeof BrainNotePathSchema>;

/** Content hash of a note's bytes; the optimistic-concurrency token for saves. */
export const BrainEtagSchema = z.string().regex(/^[a-f0-9]{32}$/);

export const BrainNoteSchema = z.object({
  path: BrainNotePathSchema,
  content: z.string(),
  etag: BrainEtagSchema,
  updatedAt: z.iso.datetime(),
});
export type BrainNote = z.infer<typeof BrainNoteSchema>;

export const BrainTreeEntrySchema = z.object({
  path: z.string(),
  name: z.string(),
  kind: z.enum(["folder", "note"]),
  /** Notes directly inside a folder; omitted for notes. */
  noteCount: z.number().int().nonnegative().optional(),
  updatedAt: z.iso.datetime().optional(),
});
export type BrainTreeEntry = z.infer<typeof BrainTreeEntrySchema>;

export const BrainTreeQuerySchema = z.object({
  dir: BrainFolderPathSchema.default(""),
  cursor: z.string().max(1100).optional(),
  limit: z.coerce.number().int().min(1).max(BRAIN_TREE_PAGE_MAX).default(BRAIN_TREE_PAGE_MAX),
});

export const BrainTreePageSchema = z.object({
  dir: z.string(),
  entries: z.array(BrainTreeEntrySchema).max(BRAIN_TREE_PAGE_MAX),
  nextCursor: z.string().nullable(),
});
export type BrainTreePage = z.infer<typeof BrainTreePageSchema>;

export const BrainWriteNoteRequestSchema = z.object({
  path: BrainNotePathSchema,
  content: z.string().refine((value) => byteLength(value) <= BRAIN_NOTE_MAX_BYTES, "note too large"),
  /** null creates a new note and fails if it already exists. */
  baseEtag: BrainEtagSchema.nullable(),
});
export type BrainWriteNoteRequest = z.infer<typeof BrainWriteNoteRequestSchema>;

export const BrainWriteNoteResultSchema = z.object({
  path: BrainNotePathSchema,
  etag: BrainEtagSchema,
  updatedAt: z.iso.datetime(),
  created: z.boolean(),
});
export type BrainWriteNoteResult = z.infer<typeof BrainWriteNoteResultSchema>;

/** A 409 save answers with the note as it is now, so the client can offer "Use theirs". */
export const BrainConflictBodySchema = z.object({
  error: z.string(),
  code: z.literal("conflict"),
  current: BrainNoteSchema.nullable(),
});
export type BrainConflictBody = z.infer<typeof BrainConflictBodySchema>;

export const BrainDeleteNoteResultSchema = z.object({
  path: BrainNotePathSchema,
  trashPath: z.string(),
  entryId: z.string().uuid(),
  undoUntil: z.iso.datetime(),
});
export type BrainDeleteNoteResult = z.infer<typeof BrainDeleteNoteResultSchema>;

export const BrainRestoreNoteRequestSchema = z.object({
  trashPath: z.string().regex(/^\.trash\/[0-9a-f-]{36}$/),
  entryId: z.string().uuid(),
});
export type BrainRestoreNoteRequest = z.infer<typeof BrainRestoreNoteRequestSchema>;

export const BrainRestoreNoteResultSchema = z.object({ path: BrainNotePathSchema });

export const BrainStatusSchema = z.object({
  enabled: z.boolean(),
  /** "ready", or "degraded" when the service started but a dependency failed. */
  state: z.enum(["ready", "unavailable"]),
  computerName: z.string().max(120),
  vaultPath: z.literal("~/brain"),
  noteCount: z.number().int().nonnegative(),
  /** The vault folder exists on disk. */
  initialized: z.boolean(),
  checkedAt: z.iso.datetime(),
});
export type BrainStatus = z.infer<typeof BrainStatusSchema>;
