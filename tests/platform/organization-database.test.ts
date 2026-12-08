import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { expect, it } from "vitest";
import { bootstrapPlatformOrganizationDatabase, ORGANIZATION_SCHEMA_REVISION } from "../../packages/platform/src/organizations/database.js";
import { bootstrapTeamOrgDatabase, TEAM_ORG_SCHEMA_REVISION, type TeamOrgDatabase } from "../../packages/platform/src/team/database.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "./platform-db-test-helper.js";

it("upgrades the prior Team and organizations schema without fencing or rebinding old members", async () => {
  const fixture = await createTestPlatformDb({ freshSchema: true });
  const db = fixture.db.kysely as unknown as Kysely<TeamOrgDatabase>;
  try {
    await bootstrapPlatformOrganizationDatabase(db);
    await bootstrapTeamOrgDatabase(db);
    const organizationId = "org_upgrade";
    const actorId = "user_upgrade";
    const groupId = randomUUID();
    await sql`UPDATE platform_schema_revisions SET generation = CASE scope WHEN 'team-org' THEN 9 ELSE 2 END
      WHERE scope IN ('team-org', 'organizations')`.execute(db);
    await sql`ALTER TABLE organization_memberships ADD COLUMN quarantined BOOLEAN NOT NULL DEFAULT true`.execute(db);
    await sql`ALTER TABLE organization_clerk_cleanups DROP CONSTRAINT organization_clerk_cleanups_kind_check`.execute(db);
    await sql`INSERT INTO organization_clerk_cleanups (organization_id, kind, target_id)
      VALUES (${organizationId}, 'remove_membership', ${actorId}), (${organizationId}, 'revoke_invitation', 'orginv_keep')`.execute(db);
    const now = new Date();
    await db.insertInto("organizations").values({
      organization_id: organizationId, name: "Upgrade", slug: "upgrade", lifecycle: "active", ai_submission: "members", source_updated_at: now,
    }).execute();
    await db.insertInto("organization_memberships").values({
      organization_id: organizationId, actor_id: actorId, membership_id: "orgmem_replacement",
      role: "org:member", state: "active", membership_epoch: 1, source_updated_at: now,
    }).execute();
    await db.insertInto("organization_groups").values({ organization_id: organizationId, group_id: groupId, name: "Old team", created_by: actorId }).execute();
    await db.insertInto("organization_group_members").values({ group_id: groupId, actor_id: actorId, added_by: actorId }).execute();

    await bootstrapPlatformOrganizationDatabase(db);
    await bootstrapTeamOrgDatabase(db);

    expect(await db.selectFrom("organization_memberships").select(["membership_id", "state"]).execute())
      .toEqual([{ membership_id: "orgmem_replacement", state: "active" }]);
    expect(await db.selectFrom("organization_membership_clock").select(["membership_id", "state"]).execute())
      .toEqual([{ membership_id: "orgmem_replacement", state: "active" }]);
    expect(await db.selectFrom("organization_group_members").select("membership_id").execute()).toEqual([{ membership_id: null }]);
    expect(await db.selectFrom("organization_clerk_cleanups").select("target_id").execute()).toEqual([{ target_id: "orginv_keep" }]);
    const revisions = await sql`SELECT generation, fingerprint FROM platform_schema_revisions WHERE scope IN ('team-org', 'organizations') ORDER BY scope`.execute(db);
    expect(revisions.rows).toEqual([ORGANIZATION_SCHEMA_REVISION, TEAM_ORG_SCHEMA_REVISION]);
  } finally {
    await destroyTestPlatformDb(fixture.db);
  }
});
