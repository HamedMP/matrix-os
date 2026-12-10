import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import { AssignedTasksPageSchema, AssignedTasksQuerySchema, TaskSourceListSchema } from "@matrix-os/contracts/tasks";

/**
 * Studio Tasks (spec 2797, Figma 3e.5): what is assigned to the owner on their project boards and in their
 * connected Linear and GitHub accounts. Only the owner's own Studio hosts read it: the rows come from the
 * owner's connected accounts, so nothing is grantable to apps, views or tokens.
 */
export const SCOPES = {
  "tasks.read": { tier: "ordinary", title: "See tasks assigned to you in Linear, GitHub and your project boards", warning: "" },
} as const satisfies Record<string, AppOsScopeDefinition>;

export const OPERATIONS = {
  "tasks.sources.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "tasks.read",
    input: z.strictObject({}),
    output: TaskSourceListSchema,
  },
  "tasks.assigned.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "tasks.read",
    input: AssignedTasksQuerySchema,
    output: AssignedTasksPageSchema,
  },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

export const BINDINGS = {
  "tasks.sources.list": { title: "List your task sources", stability: "beta", grantableTo: [], http: true },
  "tasks.assigned.list": { title: "List tasks assigned to you", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<string, PublicApiBinding>;
