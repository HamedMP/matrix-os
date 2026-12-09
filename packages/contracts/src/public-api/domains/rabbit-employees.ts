import { z } from "zod/v4";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import { CollaborationOrganizationIdSchema } from "#collaboration-identity";
import type { PublicApiBinding } from "#public-api/bindings";
import { RabbitIdSchema } from "#rabbits/ids";
import { RabbitProfileResponseSchema } from "#rabbits/patch";
import { RABBIT_LIST_DEFAULT, RABBIT_LIST_MAX, RabbitCursorSchema, RabbitListResponseSchema } from "#rabbits/profile";

/** D62 reads the selected organization through the signed-in Team session. */
export const SCOPES = {
  "rabbits.employees_read": { tier: "ordinary", title: "Read employees of your current organization", warning: "", humanOnly: true },
} as const satisfies Record<string, AppOsScopeDefinition>;

const employeeRead = { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "rabbits.employees_read" } as const;
export const OPERATIONS = {
  "rabbits.employees.list": {
    ...employeeRead,
    input: z.strictObject({
      organizationId: CollaborationOrganizationIdSchema, cursor: RabbitCursorSchema.optional(),
      limit: z.number().int().min(1).max(RABBIT_LIST_MAX).default(RABBIT_LIST_DEFAULT),
    }),
    output: RabbitListResponseSchema,
  },
  "rabbits.employees.profile": {
    ...employeeRead, input: z.strictObject({ organizationId: CollaborationOrganizationIdSchema, rabbitId: RabbitIdSchema }),
    output: RabbitProfileResponseSchema,
  },
} as const;

export const BINDINGS = {
  "rabbits.employees.list": { title: "List your organization's employees", stability: "beta", grantableTo: [], http: true },
  "rabbits.employees.profile": { title: "Read an employee rabbit profile", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<keyof typeof OPERATIONS, PublicApiBinding>;
