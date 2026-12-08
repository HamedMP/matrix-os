/**
 * Groups ("teams" in the UI) for an organization (spec 2789 R-18).
 * - Create is idempotent by live name: `ON CONFLICT DO NOTHING`, then select.
 * - Rename is revision-checked in the UPDATE itself.
 * - Delete is a soft delete plus member rows in one transaction; a repeat
 *   delete of a deleted group is a no-op.
 * - Only active organization members may be added.
 * - A person's places end with their organization membership, in the same
 *   transaction (`clearTeamPlaces`), so rejoining never brings old teams back.
 */
import { randomUUID } from "node:crypto";
import { TEAM_GROUPS_PER_ORG, TEAM_MAX_MEMBERS, type OrganizationGroup } from "@matrix-os/contracts";
import { sql, type Kysely } from "kysely";
import type { TeamOrgDatabase } from "./database.js";
import { recordOrgAudit } from "./audit.js";
import { TeamOrgError } from "./http.js";

export class TeamGroups {
  constructor(private readonly db: Kysely<TeamOrgDatabase>, private readonly now: () => Date = () => new Date()) {}

  async list(organizationId: string): Promise<OrganizationGroup[]> {
    const groups = await this.db.selectFrom("organization_groups")
      .select(["group_id", "name", "revision"])
      .where("organization_id", "=", organizationId)
      .where("deleted_at", "is", null)
      .orderBy(sql`lower(name)`)
      .limit(TEAM_GROUPS_PER_ORG)
      .execute();
    if (groups.length === 0) return [];
    // Only active members count; someone joining through an invite has their row before the projection shows them.
    const members = await this.db.selectFrom("organization_group_members as gm")
      .innerJoin("organization_memberships as m", (join) => join
        .on("m.organization_id", "=", organizationId)
        .onRef("m.actor_id", "=", "gm.actor_id")
        .onRef("m.membership_id", "=", "gm.membership_id"))
      .select(["gm.group_id", "gm.actor_id"])
      .where("gm.group_id", "in", groups.map((group) => group.group_id))
      .where("m.state", "=", "active")
      .where("m.quarantined", "=", false)
      .orderBy("gm.actor_id")
      .execute();
    const byGroup = new Map<string, string[]>();
    for (const row of members) {
      const list = byGroup.get(row.group_id) ?? [];
      if (list.length < TEAM_MAX_MEMBERS) list.push(row.actor_id);
      byGroup.set(row.group_id, list);
    }
    return groups.map((group) => {
      const memberActorIds = byGroup.get(group.group_id) ?? [];
      return { groupId: group.group_id, name: group.name, revision: Number(group.revision), memberCount: memberActorIds.length, memberActorIds };
    });
  }

  async create(input: { organizationId: string; name: string; actorId: string }): Promise<{ group: OrganizationGroup; created: boolean }> {
    const result = await this.createRow(input);
    if (result.created) return result;
    // An existing team comes back with its real members, not an empty shell.
    const existing = (await this.list(input.organizationId)).find((group) => group.groupId === result.group.groupId);
    return { group: existing ?? result.group, created: false };
  }

  private async createRow(input: { organizationId: string; name: string; actorId: string }): Promise<{ group: OrganizationGroup; created: boolean }> {
    const name = input.name.trim();
    return this.db.transaction().execute(async (trx) => {
      // Serialize creates per organization so the 200-group cap holds under concurrency.
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`team-groups:${input.organizationId}`}))`.execute(trx);
      const count = await trx.selectFrom("organization_groups")
        .select((eb) => eb.fn.countAll<string>().as("count"))
        .where("organization_id", "=", input.organizationId)
        .where("deleted_at", "is", null)
        .executeTakeFirstOrThrow();
      const existing = await findLiveByName(trx, input.organizationId, name);
      if (!existing && Number(count.count) >= TEAM_GROUPS_PER_ORG) throw new TeamOrgError("limit", "This organization has the maximum number of teams");
      const inserted = existing ? undefined : await trx.insertInto("organization_groups")
        .values({ group_id: randomUUID(), organization_id: input.organizationId, name, created_by: input.actorId, created_at: this.now() })
        .onConflict((conflict) => conflict.expression(sql`organization_id, lower(name)`).where("deleted_at", "is", null).doNothing())
        .returning(["group_id"])
        .executeTakeFirst();
      if (inserted) await recordOrgAudit(trx, { organizationId: input.organizationId, actorId: input.actorId, action: "team.group.created", subjectRef: inserted.group_id });
      const row = inserted ? await findLiveById(trx, input.organizationId, inserted.group_id) : existing ?? await findLiveByName(trx, input.organizationId, name);
      if (!row) throw new TeamOrgError("conflict", "Changed elsewhere");
      return { group: { groupId: row.group_id, name: row.name, revision: Number(row.revision), memberCount: 0, memberActorIds: [] }, created: Boolean(inserted) };
    });
  }

  async rename(input: { organizationId: string; groupId: string; name: string; revision: number; actorId: string }): Promise<void> {
    const result = await this.db.transaction().execute(async (trx) => {
      const updated = await trx.updateTable("organization_groups")
        .set({ name: input.name.trim(), revision: sql`revision + 1` })
        .where("group_id", "=", input.groupId)
        .where("organization_id", "=", input.organizationId)
        .where("deleted_at", "is", null)
        .where("revision", "=", input.revision)
        .returning("group_id")
        .executeTakeFirst();
      if (updated) await recordOrgAudit(trx, { organizationId: input.organizationId, actorId: input.actorId, action: "team.group.renamed", subjectRef: input.groupId });
      return updated;
    }).catch((error: unknown) => {
      if (isUniqueViolation(error)) throw new TeamOrgError("conflict", "A team with that name already exists");
      throw error;
    });
    if (result) return;
    const exists = await findLiveById(this.db, input.organizationId, input.groupId);
    throw exists ? new TeamOrgError("conflict", "Changed elsewhere") : new TeamOrgError("not_found", "Team not found");
  }

  async remove(input: { organizationId: string; groupId: string; actorId: string }): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const result = await trx.updateTable("organization_groups")
        .set({ deleted_at: this.now(), revision: sql`revision + 1` })
        .where("group_id", "=", input.groupId)
        .where("organization_id", "=", input.organizationId)
        .where("deleted_at", "is", null)
        .returning("group_id")
        .executeTakeFirst();
      if (!result) return;
      await trx.deleteFrom("organization_group_members").where("group_id", "=", input.groupId).execute();
      await recordOrgAudit(trx, { organizationId: input.organizationId, actorId: input.actorId, action: "team.group.deleted", subjectRef: input.groupId });
    });
  }

  async addMember(input: { organizationId: string; groupId: string; memberActorId: string; actorId: string }): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      // The membership row is share-locked, and before the team row. A membership that is ending at
      // this moment (`clearTeamPlaces` runs in its transaction) is waited for and then seen as ended,
      // so no place is added after the person's places were cleared. Membership first, team second,
      // is also the order the membership webhook takes them in when it applies an invite's teams.
      const member = await trx.selectFrom("organization_memberships").select("membership_id")
        .where("organization_id", "=", input.organizationId).where("actor_id", "=", input.memberActorId)
        .where("state", "=", "active").where("quarantined", "=", false)
        .forShare().executeTakeFirst();
      const group = await trx.selectFrom("organization_groups").select("group_id")
        .where("group_id", "=", input.groupId).where("organization_id", "=", input.organizationId).where("deleted_at", "is", null)
        .forUpdate().executeTakeFirst();
      if (!group) throw new TeamOrgError("not_found", "Team not found");
      if (!member) throw new TeamOrgError("not_found", "Organization member not found");
      await trx.insertInto("organization_group_members")
        .values({ group_id: input.groupId, actor_id: input.memberActorId, membership_id: member.membership_id, added_by: input.actorId, added_at: this.now() })
        .onConflict((conflict) => conflict.columns(["group_id", "actor_id"])
          .doUpdateSet({ membership_id: member.membership_id, added_by: input.actorId, added_at: this.now() })
          .where(sql<boolean>`organization_group_members.membership_id IS DISTINCT FROM EXCLUDED.membership_id`))
        .execute();
      await trx.updateTable("organization_groups").set({ revision: sql`revision + 1` }).where("group_id", "=", input.groupId).execute();
      await recordOrgAudit(trx, { organizationId: input.organizationId, actorId: input.actorId, action: "team.group.member_added", subjectRef: input.groupId, detail: { member: input.memberActorId } });
    });
  }

  async removeMember(input: { organizationId: string; groupId: string; memberActorId: string; actorId: string }): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const group = await trx.selectFrom("organization_groups").select("group_id")
        .where("group_id", "=", input.groupId).where("organization_id", "=", input.organizationId).where("deleted_at", "is", null)
        .forUpdate().executeTakeFirst();
      if (!group) throw new TeamOrgError("not_found", "Team not found");
      const removed = await trx.deleteFrom("organization_group_members")
        .where("group_id", "=", input.groupId).where("actor_id", "=", input.memberActorId).returning("actor_id").executeTakeFirst();
      if (removed) {
        await trx.updateTable("organization_groups").set({ revision: sql`revision + 1` }).where("group_id", "=", input.groupId).execute();
        await recordOrgAudit(trx, { organizationId: input.organizationId, actorId: input.actorId, action: "team.group.member_removed", subjectRef: input.groupId, detail: { member: input.memberActorId } });
      }
    });
  }

  /** Live group ids of this organization among `groupIds` (used to validate invite groups). */
  async liveGroupIds(organizationId: string, groupIds: readonly string[]): Promise<Set<string>> {
    if (groupIds.length === 0) return new Set();
    const rows = await this.db.selectFrom("organization_groups").select("group_id")
      .where("organization_id", "=", organizationId).where("deleted_at", "is", null).where("group_id", "in", [...groupIds])
      .execute();
    return new Set(rows.map((row) => row.group_id));
  }
}

/**
 * Ends every team place a person holds in one organization. Runs in the transaction that ends their
 * organization membership (the repository's membership-ended hook), so a later membership of the
 * same person starts with no teams from the old one. No team row is locked or changed here.
 */
export async function clearTeamPlaces(executor: Kysely<TeamOrgDatabase>, input: { organizationId: string; actorId: string; membershipId: string }): Promise<void> {
  await executor.deleteFrom("organization_group_members").where("actor_id", "=", input.actorId)
    .where((eb) => eb.or([eb("membership_id", "=", input.membershipId), eb("membership_id", "is", null)]))
    .where("group_id", "in", (eb) => eb.selectFrom("organization_groups").select("group_id").where("organization_id", "=", input.organizationId))
    .execute();
}

async function findLiveByName(db: Kysely<TeamOrgDatabase>, organizationId: string, name: string) {
  return db.selectFrom("organization_groups").select(["group_id", "name", "revision"])
    .where("organization_id", "=", organizationId).where("deleted_at", "is", null)
    .where(sql`lower(name)`, "=", name.toLowerCase())
    .executeTakeFirst();
}

async function findLiveById(db: Kysely<TeamOrgDatabase>, organizationId: string, groupId: string) {
  return db.selectFrom("organization_groups").select(["group_id", "name", "revision"])
    .where("organization_id", "=", organizationId).where("deleted_at", "is", null).where("group_id", "=", groupId)
    .executeTakeFirst();
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505";
}
