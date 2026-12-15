import { SessionId } from "./ids.ts";
import { z } from "zod";
import { FolderPath } from "./chat-tools.ts";

const revision = z.string().regex(/^[0-9a-f]{64}$/);
export const BranchName = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,119}$/)
  .refine((name) => !name.includes("..") && !name.endsWith("/") && !name.endsWith(".") && !name.includes("//"));
const checkout = z.object({ path: FolderPath, branch: z.string().max(255).nullable() });
export const RepoState = z.object({
  root: FolderPath,
  revision,
  branch: z.string().nullable(),
  head: z.string(),
  staged: z.string().array().max(500),
  worktrees: checkout.array().max(256),
  managed: z.boolean(),
  origin: z.boolean(),
  github: z.string().nullable(),
});
export type RepoState = z.infer<typeof RepoState>;
export const GitOperation = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("branch"), name: BranchName }),
  z.strictObject({ kind: z.literal("commit"), message: z.string().trim().min(1).max(500) }),
  z.strictObject({ kind: z.literal("push") }),
  z.strictObject({ kind: z.literal("pr") }),
  z.strictObject({ kind: z.literal("create"), name: BranchName, base: BranchName }),
  z.strictObject({ kind: z.literal("remove") }),
]);
export type GitOperation = z.infer<typeof GitOperation>;
const cursor = z.int().min(0).max(50000);
const entry = z.object({ name: z.string().min(1).max(255), path: FolderPath, kind: z.enum(["folder", "file"]) });
export const WorkspaceRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("repo"), cwd: FolderPath }),
  z.strictObject({
    action: z.literal("git"),
    cwd: FolderPath,
    revision,
    confirmed: z.literal(true),
    operation: GitOperation,
  }),
  z.strictObject({
    action: z.literal("restore"),
    sessionId: SessionId,
    turnId: z.string().regex(/^trn_[a-z0-9-]{1,64}$/),
    confirmed: z.literal(true),
  }),
  z.strictObject({ action: z.literal("resolve"), cwd: FolderPath }),
  z.strictObject({ action: z.literal("list"), cwd: FolderPath, path: FolderPath, cursor: cursor.optional() }),
  z.strictObject({ action: z.literal("preview"), cwd: FolderPath, path: FolderPath }),
]);
export type WorkspaceRequest = z.infer<typeof WorkspaceRequest>;
export const WorkspaceReply = z.discriminatedUnion("action", [
  z.object({ action: z.literal("repo"), state: RepoState }),
  z.object({ action: z.literal("git"), checkout: checkout.optional(), message: z.string().max(1000) }),
  z.object({ action: z.literal("restore") }),
  z.object({ action: z.literal("resolve"), cwd: FolderPath }),
  z.object({ action: z.literal("list"), entries: entry.array().max(100), nextCursor: cursor.nullable() }),
  z.object({ action: z.literal("preview"), text: z.string().max(256 * 1024) }),
]);
export type WorkspaceReply = z.infer<typeof WorkspaceReply>;
