import { z } from "zod";

const id = (prefix: string) =>
  z
    .string()
    .regex(new RegExp(`^${prefix}_[a-z0-9-]{1,64}$`))
    .brand(prefix);

export const ComputerId = id("cmp");
export const ProjectId = id("prj");
export const SpaceId = id("spc");
export const SessionId = id("ses");
export const AccountId = id("acc");

export type ComputerId = z.infer<typeof ComputerId>;
export type ProjectId = z.infer<typeof ProjectId>;
export type SpaceId = z.infer<typeof SpaceId>;
export type SessionId = z.infer<typeof SessionId>;
export type AccountId = z.infer<typeof AccountId>;

export const Connection = z.enum(["local", "ssh", "cloud", "relay"]);
export type Connection = z.infer<typeof Connection>;

export const Reachability = z.enum(["online", "retrying", "offline"]);
export type Reachability = z.infer<typeof Reachability>;

export const Computer = z.object({
  id: ComputerId,
  name: z.string().min(1).max(80),
  connection: Connection,
  reachability: Reachability,
  isThisComputer: z.boolean(),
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
  kind: SessionKind,
  title: z.string().min(1).max(120),
  harness: z.string().max(40).nullable(),
  accountId: AccountId.nullable(),
  branch: z.string().max(120).nullable(),
  status: SessionStatus,
  updatedAt: z.iso.datetime(),
});
export type Session = z.infer<typeof Session>;

export const Project = z.object({
  id: ProjectId,
  computerId: ComputerId,
  name: z.string().min(1).max(80),
  path: z.string().min(1).max(4096),
  branch: z.string().max(120).nullable(),
});
export type Project = z.infer<typeof Project>;

export const Space = z.object({
  id: SpaceId,
  name: z.string().min(1).max(80),
  icon: z.enum(["rocket", "layers", "feather", "box"]),
  tabCount: z.number().int().nonnegative(),
  computerCount: z.number().int().nonnegative(),
});
export type Space = z.infer<typeof Space>;

export const AiAccount = z.object({
  id: AccountId,
  provider: z.enum(["anthropic", "openai", "google", "openrouter"]),
  label: z.string().min(1).max(80),
  harness: z.string().min(1).max(40),
});
export type AiAccount = z.infer<typeof AiAccount>;
