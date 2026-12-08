/**
 * Fleet authorization (spec 2789 §9 "Fleet, templates, quotes, batches"): a customer
 * `org:admin` or an active FDE engagement, checked with `fleetPermissionsFor`; never guests.
 */
import type { FleetPermission } from "@matrix-os/contracts";
import type { Kysely } from "kysely";
import { TeamOrgError } from "../team/http.js";
import type { FdeFleetDatabase } from "./database.js";
import { fleetPermissionsFor } from "./permissions.js";

export async function requireFleetPermission(db: Kysely<FdeFleetDatabase>, input: {
  organizationId: string;
  actorId: string;
  permission: FleetPermission;
  isCurrentMember(input: { organizationId: string; actorId: string }): Promise<boolean>;
}): Promise<void> {
  if (!(await input.isCurrentMember({ organizationId: input.organizationId, actorId: input.actorId }))) {
    throw new TeamOrgError("not_found", "Organization not found");
  }
  const [membership, engagement] = await Promise.all([
    db.selectFrom("organization_memberships").select("role")
      .where("organization_id", "=", input.organizationId).where("actor_id", "=", input.actorId).where("state", "=", "active")
      .executeTakeFirst(),
    db.selectFrom("organization_fde_engagements").select("state")
      .where("organization_id", "=", input.organizationId).where("fde_actor_id", "=", input.actorId)
      .executeTakeFirst(),
  ]);
  const role = membership?.role === "org:admin" ? "org:admin" : membership ? "org:member" : null;
  if (!fleetPermissionsFor({ role, engagement: engagement?.state ?? null }).has(input.permission)) {
    throw new TeamOrgError("forbidden", "Forbidden");
  }
}
