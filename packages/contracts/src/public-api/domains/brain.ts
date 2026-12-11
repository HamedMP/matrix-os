import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import { BrainEntityDecisionSchema, BrainEntityListQuerySchema, BrainEntityListSchema, BrainEntitySchema } from "../../brain/entities.js";

const BrainEntityListResultSchema = z.discriminatedUnion("state", [
  BrainEntityListSchema.extend({ state: z.literal("ready") }).strict(),
  z.strictObject({ state: z.literal("disabled") }),
]);

export const SCOPES = {
  "brain.entities.read": { tier: "risky", title: "Read what Brain learned", warning: "Only you can read your learned items here.", humanOnly: true },
  "brain.entities.write": { tier: "risky", title: "Dismiss what Brain learned", warning: "Only you can dismiss your learned items here.", humanOnly: true },
} as const satisfies Record<string, AppOsScopeDefinition>;

export const OPERATIONS = {
  "brain.entities.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "brain.entities.read",
    input: BrainEntityListQuerySchema.strict(), output: BrainEntityListResultSchema,
  },
  "brain.entities.dismiss": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "brain.entities.write",
    input: BrainEntityDecisionSchema.extend({ id: z.string().uuid() }).strict(),
    output: z.strictObject({ entity: BrainEntitySchema }),
  },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

export const BINDINGS = {
  "brain.entities.list": { title: "List your learned Brain items", stability: "beta", grantableTo: [], http: true },
  "brain.entities.dismiss": { title: "Dismiss one of your learned Brain items", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<string, PublicApiBinding>;
