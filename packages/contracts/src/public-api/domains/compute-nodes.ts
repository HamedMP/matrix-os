import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import {
  ComputeNodeRemoveRequestSchema, ComputeNodeSchema, ComputeNodeUpdateRequestSchema, EnrollmentDecisionRequestSchema, EnrollmentDecisionSchema,
  EnrollmentLookupRequestSchema, InstallCommandRequestSchema, InstallCommandSchema, PendingEnrollmentSchema, ReadinessSchema,
} from "@matrix-os/contracts/compute-nodes";

/**
 * Bring your computers (spec 2798 §6, Figma 87.1-87.4) as App OS operations, served by the owner's gateway
 * (`packages/gateway/src/compute-nodes/operations.ts`) behind `studio_v2_compute_nodes`. Looking up and
 * approving a machine is a person's act: `computeNodes.approve` is human-only and never grantable.
 */
const NodeId = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

export const SCOPES = {
  "computeNodes.read": { tier: "ordinary", title: "See your computers, their health and capacity", warning: "" },
  "computeNodes.write": {
    tier: "risky", title: "Add, rename, update and remove your computers",
    warning: "This will be able to make install commands for new computers and remove paired ones.",
  },
  "computeNodes.approve": {
    tier: "risky", title: "Approve a computer that asks to join",
    warning: "Only you can approve a computer; Matrix never lets an app, view or token do it.", humanOnly: true,
  },
} as const satisfies Record<string, AppOsScopeDefinition>;

export const OPERATIONS = {
  "computeNodes.installCommand": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "computeNodes.write", input: InstallCommandRequestSchema, output: InstallCommandSchema },
  "computeNodes.enrollments.lookup": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "computeNodes.approve", input: EnrollmentLookupRequestSchema, output: PendingEnrollmentSchema },
  "computeNodes.enrollments.decide": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "computeNodes.approve", input: EnrollmentDecisionRequestSchema, output: EnrollmentDecisionSchema },
  "computeNodes.readiness": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "computeNodes.read", input: z.strictObject({ nodeId: NodeId }), output: ReadinessSchema },
  "computeNodes.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "computeNodes.read",
    input: z.strictObject({}), output: z.strictObject({ items: z.array(ComputeNodeSchema).max(256) }),
  },
  "computeNodes.update": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "computeNodes.write", input: ComputeNodeUpdateRequestSchema, output: ComputeNodeSchema },
  "computeNodes.remove": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "computeNodes.write",
    input: ComputeNodeRemoveRequestSchema, output: z.strictObject({ removed: z.literal(true) }),
  },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

const read = ["app", "view", "token"] as const;
export const BINDINGS = {
  "computeNodes.installCommand": { title: "Make a one-line install command for a new computer", stability: "beta", grantableTo: ["token"], http: true },
  "computeNodes.enrollments.lookup": { title: "Show a computer that asks to join", stability: "beta", grantableTo: [], http: true },
  "computeNodes.enrollments.decide": { title: "Approve or deny a computer", stability: "beta", grantableTo: [], http: true },
  "computeNodes.readiness": { title: "Show a computer's readiness checks", stability: "beta", grantableTo: read, http: true },
  "computeNodes.list": { title: "List your computers", stability: "beta", grantableTo: read, http: true },
  "computeNodes.update": { title: "Rename or update a computer", stability: "beta", grantableTo: ["token"], http: true },
  "computeNodes.remove": { title: "Remove a computer", stability: "beta", grantableTo: [], http: true },
} as const satisfies Record<string, PublicApiBinding>;
