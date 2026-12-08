/**
 * Fleet authorization (spec 2789 §9 "Fleet, templates, quotes, batches"): a customer
 * `org:admin` or an active FDE engagement, checked with `fleetPermissionsFor`; never guests.
 */
import type { FleetPermission } from "@matrix-os/contracts";
import type { Kysely } from "kysely";
import { TeamOrgError } from "../team/http.js";
import type { FdeFleetDatabase } from "./database.js";
import { fleetPermissionsFor } from "./permissions.js";

/** The actor's fleet permissions in an org; not_found when they are not a current member. */
export async function fleetPermissionSet(db: Kysely<FdeFleetDatabase>, input: {
  organizationId: string;
  actorId: string;
  now?: Date;
  isCurrentMember(input: { organizationId: string; actorId: string }): Promise<boolean>;
}): Promise<ReadonlySet<FleetPermission>> {
  if (!(await input.isCurrentMember({ organizationId: input.organizationId, actorId: input.actorId }))) {
    throw new TeamOrgError("not_found", "Organization not found");
  }
  const [membership, engagement] = await Promise.all([
    db.selectFrom("organization_memberships").select("role")
      .where("organization_id", "=", input.organizationId).where("actor_id", "=", input.actorId).where("state", "=", "active")
      .where("quarantined", "=", false)
      .executeTakeFirst(),
    db.selectFrom("organization_fde_engagements").select(["state", "readonly_until"])
      .where("organization_id", "=", input.organizationId).where("fde_actor_id", "=", input.actorId)
      .executeTakeFirst(),
  ]);
  if (!membership) throw new TeamOrgError("not_found", "Organization not found");
  const role = membership.role === "org:admin" ? "org:admin" : "org:member";
  // Read-only access ends at readonly_until (spec R-47), whether or not the sweep has run yet.
  const lapsed = engagement?.state === "readonly" && engagement.readonly_until !== null
    && engagement.readonly_until.getTime() <= (input.now ?? new Date()).getTime();
  return fleetPermissionsFor({ role, engagement: lapsed ? "ended" : engagement?.state ?? null });
}

export async function requireFleetPermission(db: Kysely<FdeFleetDatabase>, input: {
  organizationId: string;
  actorId: string;
  permission: FleetPermission;
  now?: Date;
  isCurrentMember(input: { organizationId: string; actorId: string }): Promise<boolean>;
}): Promise<ReadonlySet<FleetPermission>> {
  const permissions = await fleetPermissionSet(db, input);
  if (!permissions.has(input.permission)) throw new TeamOrgError("forbidden", "Forbidden");
  return permissions;
}
