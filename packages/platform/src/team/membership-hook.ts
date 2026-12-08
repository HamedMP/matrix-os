/** Apply Matrix team assignments after Clerk has accepted an invitation and projected its member. */
import { sql, type Kysely, type Selectable } from "kysely";
import type { MembershipProjectionHook } from "../organizations/commands.js";
import type { OrganizationInvitesTable, TeamOrgDatabase } from "./database.js";

export function createTeamMembershipHook(): MembershipProjectionHook {
  return async (executor, { organizationId, actorId }) => {
    await settleAcceptedInvites(executor as unknown as Kysely<TeamOrgDatabase>, { organizationId, actorId });
    await settleLinkTeams(executor as unknown as Kysely<TeamOrgDatabase>, { organizationId, actorId });
  };
}

/** A link receipt can arrive before projection, or after a different membership replaced it. */
export async function settleLinkTeams(db: Kysely<TeamOrgDatabase>, filter?: { organizationId: string; actorId: string }) {
  let pending = db.selectFrom("organization_invite_redemptions as r")
    .innerJoin("organization_invites as i", "i.invite_id", "r.invite_id")
    .innerJoin("organization_memberships as m", (join) => join.onRef("m.organization_id", "=", "i.organization_id")
      .onRef("m.actor_id", "=", "r.actor_id").onRef("m.membership_id", "=", "r.membership_id"))
    .selectAll("i").select(["r.actor_id", "r.updated_at", "m.membership_id", "m.state as membership_state"])
    .where("r.teams_pending", "=", true).where("r.link_creation_confirmed", "=", true).where("r.state", "=", "joined");
  if (filter) pending = pending.where("i.organization_id", "=", filter.organizationId).where("r.actor_id", "=", filter.actorId);
  const rows = await pending.orderBy("r.membership_id").orderBy("r.invite_id").limit(50).forShare("m").forUpdate("r").execute();
  for (const row of rows) {
    if (row.membership_state === "active") await applyInviteTeams(db, row, row.actor_id, row.membership_id, row.updated_at);
    await db.updateTable("organization_invite_redemptions").set({ teams_pending: false })
      .where("invite_id", "=", row.invite_id).where("actor_id", "=", row.actor_id).execute();
  }
  return rows.length;
}

export async function lockMembershipProjection(db: Kysely<TeamOrgDatabase>, organizationId: string) {
  await db.selectFrom("organizations").select("organization_id").where("organization_id", "=", organizationId).forUpdate().execute();
}

/** Both webhook orders work. The sweeper also covers memberships recovered by Clerk reconciliation. */
export async function settleAcceptedInvites(db: Kysely<TeamOrgDatabase>, filter: { organizationId?: string; actorId?: string } = {}) {
  let query = db.selectFrom("organization_invites as i")
    .innerJoin("organization_memberships as m", (join) => join.onRef("m.organization_id", "=", "i.organization_id")
      .onRef("m.actor_id", "=", "i.accepted_actor_id").on("m.state", "=", "active"))
    .selectAll("i").select(["m.actor_id", "m.membership_id"])
    .where("i.state", "=", "exhausted").where("i.clerk_accepted_at", "is not", null)
    .whereRef("m.clerk_created_at", ">=", "i.created_at")
    .whereRef("m.clerk_created_at", "<=", "i.clerk_accepted_at")
    .where((eb) => eb.not(eb.exists(eb.selectFrom("organization_invite_redemptions as r").select("r.invite_id")
      .whereRef("r.invite_id", "=", "i.invite_id").whereRef("r.actor_id", "=", "m.actor_id").where("r.state", "=", "joined"))));
  if (filter.organizationId) query = query.where("i.organization_id", "=", filter.organizationId);
  if (filter.actorId) query = query.where("m.actor_id", "=", filter.actorId);
  const rows = await query.orderBy("i.clerk_accepted_at").orderBy("i.invite_id").limit(50).forShare("m").forUpdate("i").execute();
  for (const row of rows) {
    await db.insertInto("organization_invite_redemptions")
      .values({ invite_id: row.invite_id, actor_id: row.actor_id, membership_id: row.membership_id, state: "joined" })
      .onConflict((conflict) => conflict.columns(["invite_id", "actor_id"])
        .doUpdateSet({ membership_id: row.membership_id, state: "joined", updated_at: sql`now()`, revision: sql`organization_invite_redemptions.revision + 1` }))
      .execute();
    await applyInviteTeams(db, row, row.actor_id, row.membership_id, row.clerk_accepted_at!);
  }
  return rows.length;
}

/** Team deletion and all additions serialize on the same live group rows. */
export async function applyInviteTeams(
  db: Kysely<TeamOrgDatabase>, invite: Selectable<OrganizationInvitesTable>, actorId: string, membershipId: string, now: Date,
) {
  if (invite.group_ids.length === 0) return;
  const live = await db.selectFrom("organization_groups").select("group_id")
    .where("organization_id", "=", invite.organization_id).where("deleted_at", "is", null).where("group_id", "in", invite.group_ids)
    .orderBy("group_id").forUpdate().execute();
  if (live.length === 0) return;
  await db.insertInto("organization_group_members")
    .values(live.map((group) => ({ group_id: group.group_id, actor_id: actorId, membership_id: membershipId, added_by: invite.created_by, added_at: now })))
    .onConflict((conflict) => conflict.columns(["group_id", "actor_id"])
      .doUpdateSet({ membership_id: membershipId, added_by: invite.created_by, added_at: now })
      .where(sql<boolean>`organization_group_members.membership_id IS DISTINCT FROM EXCLUDED.membership_id`))
    .execute();
}
