import { z } from "zod/v4";
import { StudioComputerIdSchema } from "#studio/computer-id";
import { isHomeRelativeFolderPath } from "#studio/tab-ref";

export const STUDIO_FOLDER_LIST_MAX_ENTRIES = 500;
export const StudioFolderPathSchema = z.string().refine(isHomeRelativeFolderPath, "Use a canonical home-relative folder");
export const StudioFolderEntryNameSchema = StudioFolderPathSchema.min(1).max(255).refine((name) => !name.includes("/"));
const FolderCursor = z.string().min(1).max(512).regex(/^[A-Za-z0-9._~-]+$/);
const FolderTarget = z.strictObject({ computerId: StudioComputerIdSchema, path: StudioFolderPathSchema });

/** A cursor is issued by the selected producer and validated under the same binding, path and hidden setting. */
export const StudioListFoldersRequestSchema = FolderTarget.extend({
  includeHidden: z.boolean().optional(),
  cursor: FolderCursor.optional(),
});
export type StudioListFoldersRequest = z.infer<typeof StudioListFoldersRequestSchema>;

export const StudioFolderEntrySchema = z.strictObject({
  name: StudioFolderEntryNameSchema,
  isDir: z.boolean(),
  isGitRepo: z.boolean(),
  branch: z.string().min(1).max(255).regex(/^[^\p{Cc}]+$/u).optional(),
}).refine(({ isDir, isGitRepo, branch }) => (!isGitRepo || isDir) && (branch === undefined || isGitRepo));
export type StudioFolderEntry = z.infer<typeof StudioFolderEntrySchema>;

export const StudioFolderBrowserErrorCodeSchema = z.enum([
  "invalid_request", "invalid_path", "invalid_cursor", "not_found", "not_directory",
  "permission_denied", "forbidden", "ssh_auth_required", "offline", "timeout", "target_changed", "unavailable",
  "folder_conflict", "request_conflict",
]);
export type StudioFolderBrowserErrorCode = z.infer<typeof StudioFolderBrowserErrorCodeSchema>;

const FolderError = z.strictObject({ status: z.literal("error"), code: StudioFolderBrowserErrorCodeSchema });
const FolderSuccess = FolderTarget.extend({ status: z.literal("ok") });

export const StudioListFoldersResultSchema = z.discriminatedUnion("status", [
  FolderSuccess.extend({
    entries: z.array(StudioFolderEntrySchema).max(STUDIO_FOLDER_LIST_MAX_ENTRIES),
    truncated: z.boolean(),
    nextCursor: FolderCursor.optional(),
  }).refine(({ entries, nextCursor, truncated }) => (nextCursor === undefined || truncated)
    && new Set(entries.map(({ name }) => name)).size === entries.length),
  FolderError,
]);
export type StudioListFoldersResult = z.infer<typeof StudioListFoldersResultSchema>;

/** Hosts must also reject replies after retirement of the originating binding or request. */
export function parseStudioListFoldersResult(expected: StudioListFoldersRequest, payload: unknown): StudioListFoldersResult | null {
  const parsed = StudioListFoldersResultSchema.safeParse(payload);
  if (!parsed.success) return null;
  const { data } = parsed;
  if (data.status === "ok" && (data.computerId !== expected.computerId || data.path !== expected.path)) return null;
  return data;
}

export interface StudioFolderListPort {
  listFolders(request: StudioListFoldersRequest, signal?: AbortSignal): Promise<StudioListFoldersResult>;
}

/** Match the existing Studio inline folder-create input. The listing can show other valid folder names. */
export const StudioCreateFolderNameSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
export const StudioCreateFolderRequestIdSchema = z.string().min(5).max(132).regex(/^req_[A-Za-z0-9_-]+$/);
const childPath = (path: string, name: string) => path === "" ? name : `${path}/${name}`;

/** `path` is the explicit parent. Hosts without browse-root writes can decline an empty parent before dispatch. */
export const StudioCreateFolderRequestSchema = FolderTarget.extend({
  name: StudioCreateFolderNameSchema,
  requestId: StudioCreateFolderRequestIdSchema,
}).refine(({ path, name }) => isHomeRelativeFolderPath(childPath(path, name)));
export type StudioCreateFolderRequest = z.infer<typeof StudioCreateFolderRequestSchema>;

export const StudioCreateFolderResultSchema = z.discriminatedUnion("status", [FolderSuccess, FolderError]);
export type StudioCreateFolderResult = z.infer<typeof StudioCreateFolderResultSchema>;

export function parseStudioCreateFolderResult(expected: StudioCreateFolderRequest, payload: unknown): StudioCreateFolderResult | null {
  const parsed = StudioCreateFolderResultSchema.safeParse(payload);
  if (!parsed.success) return null;
  const { data } = parsed;
  if (data.status === "ok" && (data.computerId !== expected.computerId || data.path !== childPath(expected.path, expected.name))) return null;
  return data;
}
