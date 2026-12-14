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
