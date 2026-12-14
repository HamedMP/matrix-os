import { z } from "zod";
import { ComputerId } from "./ids.ts";

export const AttachmentId = z
  .string()
  .regex(/^att_[a-z0-9-]{1,64}$/)
  .brand<"att">();
export type AttachmentId = z.infer<typeof AttachmentId>;

export const ImageMimeType = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export type ImageMimeType = z.infer<typeof ImageMimeType>;

export const attachmentLimits = {
  imageBytes: 10 * 1024 * 1024,
  imagesPerMessage: 8,
  imageEdge: 2000,
} as const;

const base64 = z
  .string()
  .min(4)
  .max(Math.ceil(attachmentLimits.imageBytes / 3) * 4)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/);

export const ImageAttachment = z.object({
  id: AttachmentId,
  name: z.string().trim().min(1).max(255),
  mimeType: ImageMimeType,
  sizeBytes: z.int().positive().max(attachmentLimits.imageBytes),
});
export type ImageAttachment = z.infer<typeof ImageAttachment>;

export const UploadAttachment = z.strictObject({
  name: ImageAttachment.shape.name,
  mimeType: ImageMimeType,
  data: base64,
});
export type UploadAttachment = z.infer<typeof UploadAttachment>;

export const ReadAttachment = z.strictObject({ id: AttachmentId });
export const AttachmentData = z.object({ mimeType: ImageMimeType, data: base64 });
export type AttachmentData = z.infer<typeof AttachmentData>;

export const FolderPath = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine((path) => path === "~" || path.startsWith("~/") || path.startsWith("/"));
export type FolderPath = z.infer<typeof FolderPath>;

export const SlashCommand = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500),
  hint: z.string().max(200),
});
export type SlashCommand = z.infer<typeof SlashCommand>;

export const Skill = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500),
  scope: z.enum(["user", "project", "system"]),
  path: z.string().min(1).max(4096),
});
export type Skill = z.infer<typeof Skill>;

export const HarnessCommands = z.object({
  commands: SlashCommand.array().max(1000),
  skills: Skill.array().max(1000),
});
export type HarnessCommands = z.infer<typeof HarnessCommands>;

export const WorkspaceEntry = z.object({
  path: z.string().min(1).max(4096),
  kind: z.enum(["file", "directory"]),
});
export type WorkspaceEntry = z.infer<typeof WorkspaceEntry>;

export const SearchFiles = z.strictObject({ cwd: FolderPath, query: z.string().max(256) });
export const SearchFilesResult = z.object({ entries: WorkspaceEntry.array().max(100), truncated: z.boolean() });
export type SearchFilesResult = z.infer<typeof SearchFilesResult>;

export const DiffFile = z.object({
  path: z.string().min(1).max(4096),
  status: z.enum(["added", "modified", "deleted", "renamed", "untracked"]),
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
});
export type DiffFile = z.infer<typeof DiffFile>;

export const ReadDiff = z.strictObject({ cwd: FolderPath });
export const DiffResult = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("not-repo") }),
  z.object({
    kind: z.literal("repo"),
    branch: z.string().max(255).nullable(),
    files: DiffFile.array().max(500),
    patch: z.string().max(1_048_576),
    truncated: z.boolean(),
  }),
]);
export type DiffResult = z.infer<typeof DiffResult>;

export const ChatRoute = z.object({ computerId: ComputerId });
export const ChatHostHello = z.object({ generation: z.literal(1), computerId: ComputerId });
