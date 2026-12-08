/**
 * Membership checks for WS-11 routes. Reads go through the projection, which
 * refreshes stale positive evidence; writes additionally reconcile with Clerk
 * first (same as the existing organization mutation routes).
 */
import type { OrganizationMembershipProjection } from "../organizations/projection.js";
import type { PlatformOrganizationRepository } from "../organizations/repository.js";
import { TeamOrgError } from "./http.js";

export interface OrgAccessDeps {
  repository: Pick<PlatformOrganizationRepository, "getMembership" | "getOrganization">;
  projection: Pick<OrganizationMembershipProjection, "isCurrentMember" | "reconcile">;
}

export interface OrgAccess {
  organizationId: string;
  actorId: string;
  role: "org:admin" | "org:member";
  organizationSlug: string;
  organizationName: string;
}

export async function requireOrgMember(deps: OrgAccessDeps, input: { organizationId: string; actorId: string; reconcile?: boolean }): Promise<OrgAccess> {
  if (input.reconcile) await reconcileOrFail(deps.projection, input.organizationId);
  if (!(await deps.projection.isCurrentMember({ organizationId: input.organizationId, actorId: input.actorId }))) {
    throw new TeamOrgError("not_found", "Organization not found");
  }
  const [membership, organization] = await Promise.all([
    deps.repository.getMembership({ organizationId: input.organizationId, actorId: input.actorId }),
    deps.repository.getOrganization(input.organizationId),
  ]);
  if (!membership || membership.state !== "active" || !organization || organization.lifecycle !== "active") {
    throw new TeamOrgError("not_found", "Organization not found");
  }
  return {
    organizationId: input.organizationId,
    actorId: input.actorId,
    role: membership.role === "org:admin" ? "org:admin" : "org:member",
    organizationSlug: organization.slug,
    organizationName: organization.name,
  };
}

export async function requireOrgAdmin(deps: OrgAccessDeps, input: { organizationId: string; actorId: string }): Promise<OrgAccess> {
  const access = await requireOrgMember(deps, { ...input, reconcile: true });
  if (access.role !== "org:admin") throw new TeamOrgError("forbidden", "Forbidden");
  return access;
}

/**
 * Refreshes an org's roles from Clerk and fails closed (503) when the refresh is not verified, so an
 * admin-only check never runs on a stored role that may be up to 60 s old.
 */
export async function reconcileOrFail(projection: Pick<OrganizationMembershipProjection, "reconcile">, organizationId: string): Promise<void> {
  const result = await projection.reconcile(organizationId);
  if (!result.verified) throw new TeamOrgError("unavailable", "Organizations unavailable");
}
