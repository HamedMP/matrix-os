/**
 * FDE customer fleets (spec 2789 R-40..R-47, WS-11 Stack D). Layer D1: the
 * engagement between a forward-deployed engineer and a customer org, the
 * permission table, and the switcher's customer list.
 */
import { z } from "zod/v4";
import { CollaborationOrganizationIdSchema } from "#collaboration-identity";

export const FdeEngagementStateSchema = z.enum(["invited", "active", "readonly", "ended"]);

export const FdeEngagementSchema = z.object({
  organizationId: CollaborationOrganizationIdSchema,
  organizationName: z.string().min(1).max(200),
  state: FdeEngagementStateSchema,
  /** The FDE's own organization ("finna.ai"), shown as "Name (FDE, finna.ai)". */
  homeOrganizationName: z.string().min(1).max(200).optional(),
  computerCount: z.number().int().nonnegative(),
}).strict();

export const FdeCustomerListSchema = z.object({ customers: z.array(FdeEngagementSchema).max(100) }).strict();

/** What an FDE may do in a customer org (spec 2789 R-41, §9 "FDE limits"). */
export const FleetPermissionSchema = z.enum([
  "fleet.read",
  "fleet.provision",
  "fleet.rollout",
  "apps.install",
  "member.chats.read",
  "member.files.read",
  "member.brain.read",
  "billing.payer.decide",
  "billing.payer.request",
]);

export type FdeEngagement = z.infer<typeof FdeEngagementSchema>;
export type FdeEngagementState = z.infer<typeof FdeEngagementStateSchema>;
export type FleetPermission = z.infer<typeof FleetPermissionSchema>;
