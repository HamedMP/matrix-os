import { z } from "zod";

import { ComputerId } from "./ids.ts";

export const filesLimits = {
  pathChars: 4096,
  nameChars: 255,
  listEntries: 5000,
  scanEntries: 50_000,
  textBytes: 20 * 1024 * 1024,
  editableBytes: 1024 * 1024,
  cursorChars: 16,
  urlChars: 512,
  remoteBytes: 448 * 1024,
  uploadBytes: 100 * 1024 * 1024,
  batchPaths: 500,
} as const;

export const FilePath = z
  .string()
  .min(1)
  .max(filesLimits.pathChars)
  .refine((value) => !value.includes("\0"), "Paths cannot contain NUL")
  .refine(
    (value) => value === "~" || value.startsWith("~/") || value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value),
    {
      message: "Paths start with ~ or are absolute",
    },
  );
export type FilePath = z.infer<typeof FilePath>;

export const FileName = z
  .string()
  .min(1)
  .max(filesLimits.nameChars)
  .refine((value) => !/[\0/]/.test(value), "Names cannot contain / or NUL")
  .refine((value) => value !== "." && value !== "..", "Names cannot be . or ..");

export const FileKind = z.enum(["file", "folder", "symlink"]);
export type FileKind = z.infer<typeof FileKind>;

export const FileVersion = z.object({
  size: z.number().int().nonnegative(),
  mtimeMs: z.number().nonnegative(),
});
export type FileVersion = z.infer<typeof FileVersion>;

export const FileEntry = z.object({
  path: FilePath,
  name: FileName,
  kind: FileKind,
  size: z.number().int().nonnegative(),
  modifiedAt: z.iso.datetime(),
  mime: z.string().max(127).optional(),
});
export type FileEntry = z.infer<typeof FileEntry>;

const onComputer = { computerId: ComputerId.optional() };

export const ListFilesRequest = z.object({
  ...onComputer,
  path: FilePath,
  cursor: z.string().regex(/^\d+$/).max(filesLimits.cursorChars).optional(),
  limit: z.number().int().min(1).max(filesLimits.listEntries).optional(),
  hidden: z.boolean().optional(),
});
export type ListFilesRequest = z.infer<typeof ListFilesRequest>;

export const ListFilesResult = z.object({
  folder: FileEntry,
  entries: z.array(FileEntry).max(filesLimits.listEntries),
  nextCursor: z.string().max(filesLimits.cursorChars).nullable(),
  total: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type ListFilesResult = z.infer<typeof ListFilesResult>;

export const FileRequest = z.object({ ...onComputer, path: FilePath });
export type FileRequest = z.infer<typeof FileRequest>;

export const ReadTextResult = z.object({
  entry: FileEntry,
  text: z.string().max(filesLimits.textBytes),
  version: FileVersion,
});
export type ReadTextResult = z.infer<typeof ReadTextResult>;

export const WriteTextRequest = z.object({
  ...onComputer,
  path: FilePath,
  text: z.string().max(filesLimits.textBytes),
  expected: FileVersion,
});
export type WriteTextRequest = z.infer<typeof WriteTextRequest>;

export const WriteTextResult = z.object({ entry: FileEntry, version: FileVersion });
export type WriteTextResult = z.infer<typeof WriteTextResult>;

export const MediaUrlResult = z.object({
  url: z.string().startsWith("mos-file://").max(filesLimits.urlChars),
  expiresAt: z.iso.datetime(),
});
export type MediaUrlResult = z.infer<typeof MediaUrlResult>;

export const FileErrorCode = z.enum([
  "unavailable",
  "invalid",
  "not-found",
  "not-allowed",
  "not-a-folder",
  "not-a-file",
  "too-large",
  "not-text",
  "conflict",
  "exists",
  "failed",
]);
export type FileErrorCode = z.infer<typeof FileErrorCode>;

export const fileResult = <T extends z.ZodType>(value: T) =>
  z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), value }),
    z.object({ ok: z.literal(false), error: FileErrorCode }),
  ]);

export type FileResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: FileErrorCode };

export const OpenedResult = z.object({ opened: z.literal(true) });
export type OpenedResult = z.infer<typeof OpenedResult>;

export const CreateEntryRequest = z.object({
  ...onComputer,
  folder: FilePath,
  name: FileName,
  kind: z.enum(["file", "folder"]),
});
export type CreateEntryRequest = z.infer<typeof CreateEntryRequest>;

export const RenameRequest = z.object({ ...onComputer, path: FilePath, name: FileName });
export type RenameRequest = z.infer<typeof RenameRequest>;

export const PathsRequest = z.object({
  ...onComputer,
  paths: z.array(FilePath).min(1).max(filesLimits.batchPaths),
});
export type PathsRequest = z.infer<typeof PathsRequest>;

export const TransferRequest = z.object({
  ...onComputer,
  paths: z.array(FilePath).min(1).max(filesLimits.batchPaths),
  folder: FilePath,
  mode: z.enum(["copy", "move"]),
});
export type TransferRequest = z.infer<typeof TransferRequest>;

export const UploadRequest = z.object({
  ...onComputer,
  folder: FilePath,
  name: FileName,
  bytes: z.custom<Uint8Array>(
    (value) => value instanceof Uint8Array && value.byteLength <= filesLimits.uploadBytes,
    "Uploads are Uint8Array bytes within the size limit",
  ),
});
export type UploadRequest = z.infer<typeof UploadRequest>;

export const TargetRequest = z.object({ ...onComputer, path: FilePath });
export type TargetRequest = z.infer<typeof TargetRequest>;

export const EntriesResult = z.object({ entries: z.array(FileEntry).max(filesLimits.batchPaths) });
export type EntriesResult = z.infer<typeof EntriesResult>;

export const TrashResult = z.object({ trashed: z.number().int().nonnegative() });
export type TrashResult = z.infer<typeof TrashResult>;

export const SavedResult = z.object({ saved: z.boolean() });
export type SavedResult = z.infer<typeof SavedResult>;

export const FileViewer = z.enum(["markdown", "image", "html", "pdf", "audio", "video", "text", "other"]);
export type FileViewer = z.infer<typeof FileViewer>;

const mimeByExtension: Readonly<Record<string, string>> = {
  md: "text/markdown",
  markdown: "text/markdown",
  mdx: "text/markdown",
  txt: "text/plain",
  log: "text/plain",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  jsx: "text/javascript",
  ts: "text/x-typescript",
  tsx: "text/x-typescript",
  json: "application/json",
  jsonc: "application/json",
  yaml: "text/yaml",
  yml: "text/yaml",
  toml: "text/x-toml",
  xml: "text/xml",
  sh: "text/x-shellscript",
  py: "text/x-python",
  rs: "text/x-rust",
  go: "text/x-go",
  rb: "text/x-ruby",
  java: "text/x-java",
  c: "text/x-c",
  h: "text/x-c",
  cpp: "text/x-c++",
  swift: "text/x-swift",
  sql: "text/x-sql",
  ini: "text/plain",
  env: "text/plain",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  flac: "audio/flac",
  opus: "audio/ogg",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  ogv: "video/ogg",
};

export const extensionOf = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

export const mimeForName = (name: string): string | undefined => mimeByExtension[extensionOf(name)];

export const isTextMime = (mime: string | undefined) =>
  mime !== undefined && (mime.startsWith("text/") || mime === "application/json" || mime === "image/svg+xml");

export const viewerFor = (mime: string | undefined): FileViewer => {
  if (mime === undefined) return "other";
  if (mime === "text/markdown") return "markdown";
  if (mime === "text/html") return "html";
  if (mime === "application/pdf") return "pdf";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  return isTextMime(mime) ? "text" : "other";
};

export const streamedViewers: readonly FileViewer[] = ["image", "pdf", "audio", "video"];
