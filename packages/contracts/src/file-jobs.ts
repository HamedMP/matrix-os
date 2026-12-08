import { z } from "zod/v4";
import { FilesPathSchema } from "#files-api";

/**
 * Studio v2 WS-9 B3 file jobs (spec 2787 F-11): Compress, Extract and batch
 * Rename on one computer. Every job is bounded (entries, bytes, expansion)
 * and refused before it touches the disk when a limit would be crossed.
 */

export const FILE_JOB_MAX_ENTRIES = 10_000;
/** Bytes a Compress may read, or an Extract may write. */
export const FILE_JOB_MAX_BYTES = 256 * 1024 * 1024;
/** An archive that would expand more than this many times its size is refused (zip bombs). */
export const FILE_EXTRACT_MAX_RATIO = 100;
export const FILE_BATCH_RENAME_MAX = 500;
/** Jobs one owner may run at once; a fifth start is refused. */
export const FILE_JOBS_PER_OWNER = 4;

const RequiredPathSchema = FilesPathSchema.refine((value) => value.length > 0, "path required");
/** One name inside a folder: no slashes, control characters, `.` or `..`. */
export const FileNameSchema = z.string().min(1).max(255)
  .refine((value) => !/[/\\\u0000-\u001f]/.test(value) && value !== "." && value !== "..", "Invalid name");

export const FilesCompressRequestSchema = z.object({
  /** Items in one folder; the archive is written next to them. */
  paths: z.array(RequiredPathSchema).min(1).max(1_000),
}).strict();

export const FilesExtractRequestSchema = z.object({ path: RequiredPathSchema }).strict();

export const FilesBatchRenameRequestSchema = z.object({
  folder: FilesPathSchema,
  renames: z.array(z.object({ from: FileNameSchema, to: FileNameSchema }).strict()).min(1).max(FILE_BATCH_RENAME_MAX),
}).strict();

export const FilesJobResultSchema = z.object({
  ok: z.literal(true),
  /** The archive or folder written (Compress, Extract). */
  path: z.string().optional(),
  renamed: z.number().int().min(0).optional(),
}).strict();

export type FilesCompressRequest = z.infer<typeof FilesCompressRequestSchema>;
export type FilesExtractRequest = z.infer<typeof FilesExtractRequestSchema>;
export type FilesBatchRenameRequest = z.infer<typeof FilesBatchRenameRequestSchema>;
export type FilesJobResult = z.infer<typeof FilesJobResultSchema>;

export interface BatchRenameRule {
  /** Text to replace in each name (literal, case sensitive); empty keeps the name. */
  find: string;
  replace: string;
  /** Add " 1", " 2", … before the extension, in the given order. */
  number: boolean;
}

/**
 * The renames a rule produces for `names` (in order), shared by the dialog's
 * live preview and the request it sends. Unchanged names are left out; a plan
 * whose results collide or are invalid reports why instead of renaming.
 */
export function planBatchRename(names: readonly string[], rule: BatchRenameRule): { renames: Array<{ from: string; to: string }>; problem: "duplicate" | "invalid" | null } {
  const renames: Array<{ from: string; to: string }> = [];
  const results = new Set<string>();
  const untouched = new Set(names);
  for (const [index, name] of names.entries()) {
    let next = rule.find ? name.split(rule.find).join(rule.replace) : name;
    if (rule.number) {
      const dot = next.lastIndexOf(".");
      next = dot > 0 ? `${next.slice(0, dot)} ${index + 1}${next.slice(dot)}` : `${next} ${index + 1}`;
    }
    next = next.trim();
    if (!FileNameSchema.safeParse(next).success) return { renames: [], problem: "invalid" };
    if (results.has(next)) return { renames: [], problem: "duplicate" };
    results.add(next);
    if (next !== name) renames.push({ from: name, to: next });
  }
  for (const { from } of renames) untouched.delete(from);
  // A new name may not land on a file this plan leaves where it is.
  if (renames.some(({ to }) => untouched.has(to))) return { renames: [], problem: "duplicate" };
  return { renames, problem: null };
}
