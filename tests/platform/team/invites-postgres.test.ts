import { randomUUID } from "node:crypto";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { bootstrapTeamOrgDatabase, type TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { TeamGroups } from "../../../packages/platform/src/team/groups.js";
import { TeamOrgError } from "../../../packages/platform/src/team/http.js";
import { TeamInvites } from "../../../packages/platform/src/team/invites.js";
import { TeamJoin } from "../../../packages/platform/src/team/join.js";
import { TeamAppAccess } from "../../../packages/platform/src/team/app-access.js";
import { bootstrapPlatformCollaborationDatabase } from "../../../packages/platform/src/collaboration/database.js";

const { Pool } = pg;
const connectionString = process.env.MATRIX_TEST_POSTGRES_URL;
const org = "org_2race00000000000000000001";
const admin = "user_admin00000000000000000";

/** Concurrency on real PostgreSQL with independent pooled connections (spec 2789 §11). */
describe.skipIf(!connectionString)("team groups and invites on real PostgreSQL (A2 races)", () => {
  let adminDb: Kysely<Record<string, never>>;
  let db: Kysely<TeamOrgDatabase>;
  let schema: string;
  let delivered: string[];

  beforeEach(async () => {
    schema = `team_race_${randomUUID().replaceAll("-", "")}`;
    adminDb = new Kysely({ dialect: new PostgresDialect({ pool: new Pool({ connectionString, max: 1 }) }) });
    await sql`CREATE SCHEMA ${sql.id(schema)}`.execute(adminDb);
    db = new Kysely<TeamOrgDatabase>({
      dialect: new PostgresDialect({ pool: new Pool({ connectionString, max: 8, options: `-c search_path=${schema}` }) }),
    });
    await bootstrapPlatformOrganizationDatabase(db);
    await bootstrapTeamOrgDatabase(db);
    await db.insertInto("organizations").values({
      organization_id: org, name: "Race", slug: "race", ai_submission: "members", lifecycle: "active",
      source_updated_at: new Date(), verified_at: new Date(),
    }).execute();
    await db.insertInto("organization_memberships").values({
      organization_id: org, actor_id: admin, membership_id: "orgmem_admin", role: "org:admin", state: "active",
      membership_epoch: 1, source_updated_at: new Date(),
    }).execute();
    delivered = [];
  });

  afterEach(async () => {
    await db.destroy();
    await sql`DROP SCHEMA IF EXISTS ${sql.id(schema)} CASCADE`.execute(adminDb);
    await adminDb.destroy();
  });

  function invites() {
    const groups = new TeamGroups(db);
    return new TeamInvites({
      db, groups, appOrigin: "https://app.matrix-os.com",
      upstream: {
        createInvitation: async ({ emailAddress }) => { delivered.push(emailAddress); return { invitationId: `orginv_${delivered.length}` }; },
        revokeInvitation: async () => undefined,
      },
    });
  }

  it("concurrent creates of 'Finance' produce one live group", async () => {
    const groups = new TeamGroups(db);
    const results = await Promise.all(Array.from({ length: 8 }, (_, index) =>
      groups.create({ organizationId: org, name: index % 2 ? "Finance" : "finance", actorId: admin })));
    expect(new Set(results.map((result) => result.group.groupId)).size).toBe(1);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    const rows = await db.selectFrom("organization_groups").select("group_id").where("deleted_at", "is", null).execute();
    expect(rows).toHaveLength(1);
  });

  it("concurrent invites of the same email leave exactly one pending invite", async () => {
    const service = invites();
    const settled = await Promise.allSettled(Array.from({ length: 6 }, () =>
      service.createEmailInvites({ organizationId: org, organizationSlug: "race", actorId: admin, emailAddresses: ["ava@race.test"], role: "org:member", groupIds: [] })));
    expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    for (const result of settled) {
      if (result.status === "rejected") expect(result.reason).toBeInstanceOf(TeamOrgError);
    }
    const pending = await db.selectFrom("organization_invites").select("invite_id").where("state", "=", "pending").execute();
    expect(pending).toHaveLength(1);
    expect(delivered).toEqual(["ava@race.test"]);
  });

  it("two concurrent undos of one revoke: exactly one restores the invite", async () => {
    const service = invites();
    const [invite] = await service.createEmailInvites({ organizationId: org, organizationSlug: "race", actorId: admin, emailAddresses: ["leo@race.test"], role: "org:member", groupIds: [] });
    const { revision } = await service.revoke({ organizationId: org, inviteId: invite!.inviteId, actorId: admin });
    const settled = await Promise.allSettled([1, 2].map(() =>
      service.undoRevoke({ organizationId: org, organizationSlug: "race", inviteId: invite!.inviteId, revision, actorId: admin })));
    expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const row = await db.selectFrom("organization_invites").select(["state", "revision"]).where("invite_id", "=", invite!.inviteId).executeTakeFirstOrThrow();
    expect(row).toEqual({ state: "pending", revision: revision + 1 });
  });

  it("concurrent link creation never passes the 500 pending-invite cap", async () => {
    await db.insertInto("organization_invites").values(Array.from({ length: 495 }, (_, index) => ({
      invite_id: randomUUID(), organization_id: org, kind: "link" as const, email_lower: null,
      code_hash: Buffer.from(index.toString(16).padStart(64, "0"), "hex"), code_preview: "AAAA", role: "org:member" as const,
      max_uses: 1, state: "pending" as const, created_by: admin, expires_at: new Date(Date.now() + 86_400_000),
    }))).execute();
    const service = invites();
    const settled = await Promise.allSettled(Array.from({ length: 10 }, () =>
      service.createLink({ organizationId: org, organizationSlug: "race", actorId: admin, role: "org:member", groupIds: [], expiresInDays: 7, maxUses: 5, requireApproval: false })));
    expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(5);
    const pending = await db.selectFrom("organization_invites").select((eb) => eb.fn.countAll<string>().as("count")).where("state", "=", "pending").executeTakeFirstOrThrow();
    expect(Number(pending.count)).toBe(500);
  });

  it("ten people racing for a 1-use link: exactly one joins and the link is used up", async () => {
    const { url, invite } = await invites().createLink({ organizationId: org, organizationSlug: "race", actorId: admin, role: "org:member", groupIds: [], expiresInDays: 7, maxUses: 1, requireApproval: false });
    const code = url.split("/").pop()!;
    const joined: string[] = [];
    const join = new TeamJoin({
      db,
      upstream: {
        createMembership: async (_org, actorId) => { joined.push(actorId); },
        listVerifiedEmails: async () => [],
        revokeInvitation: async () => undefined,
      },
    });
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) => join.accept(code, `user_racer${String(index).padStart(19, "0")}`)));
    expect(results.filter((result) => result.status === "joined")).toHaveLength(1);
    expect(results.filter((result) => result.status === "invalid")).toHaveLength(9);
    expect(joined).toHaveLength(1);
    const row = await db.selectFrom("organization_invites").select(["use_count", "state"]).where("invite_id", "=", invite.inviteId).executeTakeFirstOrThrow();
    expect(row).toEqual({ use_count: 1, state: "exhausted" });
  });

  it("concurrent new-invite requests for one code never store more than three in an hour", async () => {
    const { url } = await invites().createLink({ organizationId: org, organizationSlug: "race", actorId: admin, role: "org:member", groupIds: [], expiresInDays: 7, maxUses: 5, requireApproval: false });
    const code = url.split("/").pop()!;
    const join = new TeamJoin({ db });
    await Promise.all(Array.from({ length: 8 }, (_, index) => join.requestNew(code, `asker${index}@race.test`)));
    const rows = await db.selectFrom("organization_access_requests").select("request_id").where("kind", "=", "new_invite").execute();
    expect(rows).toHaveLength(3);
  });

  it("access requests: concurrent duplicates collapse to one, and approve vs deny has one winner", async () => {
    await bootstrapPlatformCollaborationDatabase(db as never);
    const scopeId = randomUUID();
    const requester = "user_requester000000000000";
    await db.insertInto("organization_memberships").values({
      organization_id: org, actor_id: requester, membership_id: "orgmem_req", role: "org:member", state: "active", membership_epoch: 1, source_updated_at: new Date(),
    }).execute();
    await sql`INSERT INTO collaboration_directory (scope_id, runtime_id, owner_id, kind, organization_id, audience, authority_generation, metadata_revision, last_event_id, updated_at, app_id, app_name, app_state)
      VALUES (${scopeId}, 'vps:owner', ${admin}, 'app', ${org}, 'current_membership', 1, 1, ${randomUUID()}, now(), 'expenses', 'Expenses', 'stopped')`.execute(db);
    const access = new TeamAppAccess({ db, isCurrentMember: async () => true, reconcileOrganization: async () => undefined });
    const created = await Promise.all(Array.from({ length: 6 }, () => access.createRequest({ actorId: requester, scopeId, level: "use" })));
    expect(new Set(created.map((request) => request.requestId)).size).toBe(1);
    const request = created[0]!;
    const decisions = await Promise.allSettled([
      access.decide({ actorId: admin, requestId: request.requestId, decision: "approve", revision: request.revision }),
      access.decide({ actorId: admin, requestId: request.requestId, decision: "deny", revision: request.revision }),
    ]);
    expect(decisions.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const row = await db.selectFrom("organization_access_requests").select(["state", "revision"]).where("request_id", "=", request.requestId).executeTakeFirstOrThrow();
    expect(["approved", "denied"]).toContain(row.state);
    expect(row.revision).toBe(request.revision + 1);
  });

  it("deny and revoke of the same invite at once both finish (one lock order, no deadlock)", async () => {
    const service = invites();
    const join = new TeamJoin({ db, upstream: { createMembership: async () => undefined, listVerifiedEmails: async () => [], revokeInvitation: async () => undefined } });
    for (let round = 0; round < 5; round += 1) {
      const { url, invite } = await service.createLink({ organizationId: org, organizationSlug: "race", actorId: admin, role: "org:member", groupIds: [], expiresInDays: 7, maxUses: 5, requireApproval: true });
      const requester = `user_waiting${String(round).padStart(14, "0")}`;
      await join.accept(url.split("/").pop()!, requester);
      const results = await Promise.allSettled([
        join.decide({ organizationId: org, inviteId: invite.inviteId, actorId: requester, decision: "deny", decidedBy: admin }),
        service.revoke({ organizationId: org, inviteId: invite.inviteId, actorId: admin }),
      ]);
      for (const result of results) {
        if (result.status === "rejected") expect(String(result.reason)).not.toMatch(/deadlock/i);
      }
      const redemption = await db.selectFrom("organization_invite_redemptions").select("state").where("invite_id", "=", invite.inviteId).executeTakeFirstOrThrow();
      expect(redemption.state).toBe("denied");
    }
  });
});
