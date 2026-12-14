import { z } from "zod";
import { FolderPath } from "./chat-tools.ts";

export const WorkspaceRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("resolve"), cwd: FolderPath }),
  z.strictObject({ action: z.literal("preview"), cwd: FolderPath, path: FolderPath }),
]);
export type WorkspaceRequest = z.infer<typeof WorkspaceRequest>;
export const WorkspaceReply = z.discriminatedUnion("action", [
  z.object({ action: z.literal("resolve"), cwd: FolderPath }),
  z.object({ action: z.literal("preview"), text: z.string().max(256 * 1024) }),
]);
export type WorkspaceReply = z.infer<typeof WorkspaceReply>;
