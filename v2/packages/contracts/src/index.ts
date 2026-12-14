import { z } from "zod";

import { AccountId, ComputerId, ProjectId, SessionId } from "./ids.ts";
import { ChildKind } from "./terminal.ts";
import { ComputerIcon, LibraryColor } from "./library.ts";

export * from "./ids.ts";
export * from "./library.ts";
export * from "./desktop.ts";

export const Connection = z.enum(["local", "ssh", "cloud", "relay"]);
export type Connection = z.infer<typeof Connection>;

export const Reachability = z.enum(["online", "connecting", "retrying", "offline"]);
export type Reachability = z.infer<typeof Reachability>;

export const Computer = z.object({
  id: ComputerId,
  name: z.string().min(1).max(80),
  connection: Connection,
  reachability: Reachability,
  isThisComputer: z.boolean(),
  icon: ComputerIcon.optional(),
  color: LibraryColor.optional(),
});
export type Computer = z.infer<typeof Computer>;

export const SessionKind = z.enum(["agent", "chat", "terminal"]);
export type SessionKind = z.infer<typeof SessionKind>;

export const SessionStatus = z.enum(["working", "needs-you", "done", "failed", "idle"]);
export type SessionStatus = z.infer<typeof SessionStatus>;

export const Session = z.object({
  id: SessionId,
  computerId: ComputerId,
  projectId: ProjectId.nullable(),
  parentId: SessionId.nullable().optional(),
  childKind: ChildKind.optional(),
  kind: SessionKind,
  title: z.string().min(1).max(120),
  harness: z.string().max(40).nullable(),
  accountId: AccountId.nullable(),
  branch: z.string().max(120).nullable(),
  status: SessionStatus,
  updatedAt: z.iso.datetime(),
});
export type Session = z.infer<typeof Session>;

export const AiAccount = z.object({
  id: AccountId,
  provider: z.enum(["anthropic", "openai", "google", "openrouter"]),
  label: z.string().min(1).max(80),
  harness: z.string().min(1).max(40),
});
export type AiAccount = z.infer<typeof AiAccount>;

export * from "./theme.ts";
export * from "./files.ts";
export * from "./notifications.ts";
export * from "./chat.ts";
export * from "./terminal.ts";
export * from "./terminal-link.ts";
export * from "./layout.ts";
export * from "./computers.ts";
