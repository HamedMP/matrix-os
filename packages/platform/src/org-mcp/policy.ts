/**
 * Call-time org policy for Matrix Core MCP (spec 2691, "Org scope").
 *
 * Effective permission is `org policy ∩ user policy ∩ run scope`. The user
 * policy and run scope stay in the broker and Core tool service; this module
 * supplies the org term, read fresh from Postgres on every call, so a block
 * written by an admin denies the next call (never one already in flight).
 *
 * Org context: every organization in which the actor holds an active
 * membership in the platform projection. A member of several organizations
 * is governed by all of them; any one block denies.
 *
 * Usage attribution (`org_id` on the usage row), deterministic and minimal:
 * 1. the first organization (by id) whose policy denied the call; else
 * 2. the first organization (by id) that governs this server (has a
 *    definition or a member block for it); else
 * 3. the actor's only organization, when there is exactly one; else
 * 4. no organization: personal use of an ungoverned server by a member of
 *    several organizations is not attributed to any of them.
 */
import { orgMcpServerDefIdsForUrl, type OrgMcpToolPolicy } from "@matrix-os/contracts";
import { POSTHOG_OAUTH_SERVICE_ID } from "@matrix-os/contracts/integration-marketplace";
import { MANAGED_INTEGRATIONS } from "@matrix-os/contracts/managed-integrations";
import { ClerkActorIdSchema } from "../organizations/roles.js";
import type { OrgMcpPolicyRow, OrgMcpRepository } from "./database.js";

export interface OrgMcpDecision { orgId: string | null; allowed: boolean }

// Core uses the action id and Connect Apps uses the upstream tool name for the same MCP operation.
const postHog = MANAGED_INTEGRATIONS[POSTHOG_OAUTH_SERVICE_ID]!;
const postHogServerIds = orgMcpServerDefIdsForUrl(postHog.url).serverDefIds;
const postHogToolNames = Object.entries(postHog.actions).map(([action, { tools }]) => [action, ...tools]);

function toolPolicy(definition: OrgMcpPolicyRow["definitions"][number], toolName: string, managedPostHog: boolean): OrgMcpToolPolicy {
  if (postHogServerIds.includes(definition.serverDefId)) {
    const names = postHogToolNames.find(group => group.includes(toolName));
    const overrides = names?.filter(name => Object.hasOwn(definition.toolOverrides, name));
    // Blocks cover pasted URLs too. Only the managed planner can inherit an alias's allow.
    if (overrides?.some(name => definition.toolOverrides[name] !== "allow")) return "blocked";
    if (managedPostHog && overrides?.length) return "allow";
  }
  return Object.hasOwn(definition.toolOverrides, toolName) ? definition.toolOverrides[toolName]! : definition.defaultToolPolicy;
}

export function decideOrgMcpPolicy(rows: readonly OrgMcpPolicyRow[], toolName: string, managedPostHog = false): OrgMcpDecision {
  const denying = rows.find(row => row.memberBlocked || row.definitions.some(definition =>
    definition.mode === "block" || toolPolicy(definition, toolName, managedPostHog) === "blocked"));
  if (denying) return { orgId: denying.organizationId, allowed: false };
  const governing = rows.find(row => row.memberBlocked || row.definitions.length > 0);
  if (governing) return { orgId: governing.organizationId, allowed: true };
  return { orgId: rows.length === 1 ? rows[0]!.organizationId : null, allowed: true };
}

/**
 * `membershipAvailable` is false when the platform runs without the Clerk
 * membership projection (collaboration not configured). Saved org policy still
 * applies: any server an organization governs, or a member block on this actor,
 * is refused rather than allowed, because org context cannot be resolved.
 */
export function createOrgMcpPolicy(
  repository: Pick<OrgMcpRepository, "policyRowsForActor" | "governingOrgWithoutMembership">,
  options: { membershipAvailable?: boolean } = {},
) {
  const membershipAvailable = options.membershipAvailable ?? true;
  return {
    /** Throws on store failure; the Core tool service fails the call closed. */
    async evaluate(input: { actorId: string; serverUrl: string; toolName: string },
      matchesPreset?: (presetId: string) => Promise<boolean>): Promise<OrgMcpDecision> {
      const { serverDefIds } = orgMcpServerDefIdsForUrl(input.serverUrl);
      if (!membershipAvailable) {
        const governing = await repository.governingOrgWithoutMembership(input.actorId, serverDefIds);
        return governing ? { orgId: governing, allowed: false } : { orgId: null, allowed: true };
      }
      // Non-Clerk actors (legacy machine-only callers) have no org memberships.
      if (!ClerkActorIdSchema.safeParse(input.actorId).success) return { orgId: null, allowed: true };
      const { rows, truncated } = await repository.policyRowsForActor(input.actorId, serverDefIds);
      if (truncated) {
        console.warn("[org-mcp] membership count above the policy cap; denying");
        return { orgId: null, allowed: false };
      }
      const managedPostHog = postHogServerIds.some(id => serverDefIds.includes(id))
        && rows.some(row => row.definitions.some(definition => definition.defaultToolPolicy === "blocked"))
        && await matchesPreset?.(postHog.id);
      return decideOrgMcpPolicy(rows, input.toolName, managedPostHog);
    },
  };
}

export type OrgMcpPolicy = ReturnType<typeof createOrgMcpPolicy>;
