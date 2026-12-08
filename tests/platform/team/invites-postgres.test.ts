import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTeamOrg } from "../../../packages/platform/src/team/wiring.js";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { createOrganizationMembershipProjection } from "../../../packages/platform/src/organizations/projection.js";
import { PlatformOrganizationRepository } from "../../../packages/platform/src/organizations/repository.js";
import { bootstrapTeamOrgDatabase, type TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { TeamGroups } from "../../../packages/platform/src/team/groups.js";
import { TeamOrgError } from "../../../packages/platform/src/team/http.js";
import { TeamInvites } from "../../../packages/platform/src/team/invites.js";
import { mirrorClerkInvitation } from "../../../packages/platform/src/team/invitation-mirror.js";
import { settleLinkTeams } from "../../../packages/platform/src/team/membership-hook.js";
import { TeamJoin, type JoinUpstream } from "../../../packages/platform/src/team/join.js";
import { TeamAppAccess } from "../../../packages/platform/src/team/app-access.js";
import { readTeamRoster } from "../../../packages/platform/src/team/roster-read.js";
import { bootstrapPlatformCollaborationDatabase } from "../../../packages/platform/src/collaboration/database.js";
import { createRealPlatformCollaborationTestDatabase, type RealPlatformCollaborationTestDatabase } from "../collaboration-test-support.js";

const org = "org_2race00000000000000000001";
const admin = "user_admin00000000000000000";

/**
 * Concurrency on real PostgreSQL with independent pooled connections (spec 2789 §11). The shared
 * real-database fixture puts this file in the required Collaboration PostgreSQL lane, which fails
 * on a missing database or a skipped assertion (scripts/ci/collaboration-postgres.mjs).
 */
describe.skipIf(!process.env.MATRIX_TEST_POSTGRES_URL)("team groups and invites on real PostgreSQL (A2 races)", () => {
  let fixture: RealPlatformCollaborationTestDatabase;
  let db: Kysely<TeamOrgDatabase>;
  let delivered: string[];

  beforeEach(async () => {
    fixture = await createRealPlatformCollaborationTestDatabase();
    db = fixture.collaborationDb as unknown as Kysely<TeamOrgDatabase>;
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
    await fixture.destroy();
  });

  function invites(revokeInvitation: (organizationId: string, invitationId: string) => Promise<void> = async () => undefined) {
    const groups = new TeamGroups(db);
    return new TeamInvites({
      db, groups, appOrigin: "https://app.matrix-os.com",
      upstream: {
        createInvitation: async ({ emailAddress }) => { delivered.push(emailAddress); return { invitationId: `orginv_${delivered.length}` }; },
        revokeInvitation,
      },
    });
  }

  /** A join service over a Clerk stub that records members. */
  function joining(createMembership?: (actorId: string) => Promise<void>) {
    const added: string[] = [];
    const upstream: JoinUpstream = {
      createMembership: async (_org, actorId) => { await createMembership?.(actorId); const created = !added.includes(actorId); if (created) added.push(actorId); return { created, membershipId: `orgmem_${actorId}` }; },
      getMembership: async (_org, actorId) => (added.includes(actorId) ? { membershipId: `orgmem_${actorId}`, createdAt: new Date() } : null),
      listVerifiedEmails: async () => [],
    };
    return { join: new TeamJoin({ db, upstream }), added, upstream };
  }

  const racer = (index: number) => `user_racer${String(index).padStart(19, "0")}`;

  const link = async (overrides: { maxUses?: number; requireApproval?: boolean; groupIds?: string[]; expiresInDays?: 1 | 7 | 30 } = {}) => {
    const { url, invite } = await invites().createLink({ organizationId: org, organizationSlug: "race", actorId: admin, role: "org:member", groupIds: [], expiresInDays: 7, maxUses: 5, requireApproval: false, ...overrides });
    return { code: url.split("/").pop()!, inviteId: invite.inviteId };
  };

  /** Fills the organization to `total` active members (the admin included). */
  async function fillMembers(total: number) {
    await db.insertInto("organization_memberships").values(Array.from({ length: total - 1 }, (_, index) => ({
      organization_id: org, actor_id: `user_bulk${index}`, membership_id: `orgmem_bulk${index}`, role: "org:member", state: "active" as const,
      membership_epoch: 1, source_updated_at: new Date(),
    }))).execute();
  }

  it("keeps an accepted email invite's last seat until the accepting member is projected", async () => {
    await fillMembers(1_999);
    const [invite] = await invites().createEmailInvites({ organizationId: org, organizationSlug: "race", actorId: admin,
      emailAddresses: ["ava@race.test"], role: "org:member", groupIds: [] });
    const matrixLink = await link();
    const createdAt = new Date(invite!.createdAt);
    await mirrorClerkInvitation(db, { invitationId: "orginv_1", organizationId: org, emailAddress: "ava@race.test",
      role: "org:member", status: "accepted", actorId: racer(1), createdAt, sourceUpdatedAt: new Date(createdAt.getTime() + 1),
      expiresAt: new Date(invite!.expiresAt) });

    const admission = joining();
    expect(await admission.join.accept(matrixLink.code, racer(2))).toMatchObject({ status: "invalid" });
    expect(admission.added).toEqual([]);
  });

  it("rechecks capacity when a Clerk revoke frees a resend's seat and another join takes it", async () => {
    await fillMembers(1_999);
    const matrixLink = await link();
    const admission = joining();
    const service = invites(async (_organizationId, invitationId) => {
      const createdAt = new Date(invite!.createdAt);
      await mirrorClerkInvitation(db, { invitationId, organizationId: org, emailAddress: "ava@race.test",
        role: "org:member", status: "revoked", createdAt, sourceUpdatedAt: new Date(createdAt.getTime() + 1),
        expiresAt: new Date(invite!.expiresAt) });
      expect(await admission.join.accept(matrixLink.code, racer(2))).toMatchObject({ status: "joined" });
    });
    const [invite] = await service.createEmailInvites({ organizationId: org, organizationSlug: "race", actorId: admin,
      emailAddresses: ["ava@race.test"], role: "org:member", groupIds: [] });

    await expect(service.resend({ organizationId: org, organizationSlug: "race", actorId: admin, inviteId: invite!.inviteId }))
      .rejects.toMatchObject({ code: "limit" });
    expect(delivered).toEqual(["ava@race.test"]);
  });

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

  it("two concurrent undos of one link revoke: exactly one restores the invite", async () => {
    const service = invites();
    const { invite } = await service.createLink({ organizationId: org, organizationSlug: "race", actorId: admin,
      role: "org:member", groupIds: [], expiresInDays: 7, maxUses: 5, requireApproval: false });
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
    const { code, inviteId } = await link({ maxUses: 1 });
    const { join, added } = joining();
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) => join.accept(code, racer(index))));
    expect(results.filter((result) => result.status === "joined")).toHaveLength(1);
    expect(results.filter((result) => result.status === "invalid")).toHaveLength(9);
    expect(added).toHaveLength(1);
    const row = await db.selectFrom("organization_invites").select(["use_count", "state"]).where("invite_id", "=", inviteId).executeTakeFirstOrThrow();
    expect(row).toEqual({ use_count: 1, state: "exhausted" });
  });

  describe("cross-review fixes (#4128)", () => {
    it("P1-2: at 1,999 members, two people on two different links: exactly one is admitted", async () => {
      await fillMembers(1_999);
      const [first, second] = [await link(), await link()];
      const { join, added } = joining();
      const results = await Promise.all([join.accept(first.code, racer(1)), join.accept(second.code, racer(2))]);
      expect(results.map((result) => result.status).sort()).toEqual(["invalid", "joined"]);
      expect(added).toHaveLength(1);
      // The person who joined still holds the last place until the projection shows them.
      expect((await join.accept(first.code, racer(3))).status).toBe("invalid");
    });

    it("P1-2: a person waiting for approval holds a place against other links and new email invites", async () => {
      await fillMembers(1_999);
      const [approval, open] = [await link({ requireApproval: true }), await link()];
      const { join, added } = joining();
      expect((await join.accept(approval.code, racer(1))).status).toBe("awaiting_approval");
      expect((await join.accept(open.code, racer(2))).status).toBe("invalid");
      expect(added).toEqual([]);
      await expect(invites().createEmailInvites({ organizationId: org, organizationSlug: "race", actorId: admin, emailAddresses: ["ava@race.test"], role: "org:member", groupIds: [] }))
        .rejects.toBeInstanceOf(TeamOrgError);
    });

    const outcome = async (inviteId: string, actorId: string) => ({
      redemption: (await db.selectFrom("organization_invite_redemptions").select("state").where("invite_id", "=", inviteId).where("actor_id", "=", actorId).executeTakeFirst())?.state,
      inTeam: (await db.selectFrom("organization_group_members").select("group_id").where("actor_id", "=", actorId).execute()).length > 0,
    });

    it("r2 P1-2: a returning member whose new membership is not projected yet still holds their place", async () => {
      await fillMembers(1_999);
      const longAgo = new Date(Date.now() - 86_400_000);
      await db.insertInto("organization_memberships").values({
        organization_id: org, actor_id: racer(1), membership_id: `removed:${racer(1)}`, role: "org:member", state: "removed",
        membership_epoch: 1, source_updated_at: longAgo, updated_at: longAgo,
      }).execute();
      const [first, second] = [await link(), await link()];
      const { join } = joining();
      expect((await join.accept(first.code, racer(1))).status).toBe("joined");
      expect((await join.accept(second.code, racer(2))).status).toBe("invalid");
    });

    it("r2 P1-9: a join that finishes while its team is being deleted adds nobody to the deleted team", async () => {
      const { group } = await new TeamGroups(db).create({ organizationId: org, name: "Finance", actorId: admin });
      const target = await link({ groupIds: [group.groupId] });
      const { join } = joining();
      let accepting!: Promise<unknown>;
      await db.transaction().execute(async (trx) => {
        await trx.updateTable("organization_groups").set({ deleted_at: new Date() }).where("group_id", "=", group.groupId).execute();
        await trx.deleteFrom("organization_group_members").where("group_id", "=", group.groupId).execute();
        // The join reaches its team step while this delete is still open.
        accepting = join.accept(target.code, racer(1));
        await new Promise((resolve) => { setTimeout(resolve, 400); });
      });
      await accepting;
      expect(await outcome(target.inviteId, racer(1))).toEqual({ redemption: "joined", inTeam: false });
    });

  });

  describe("cross-review round 3 (#4128)", () => {
    const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
    const redemptionStates = async () => (await db.selectFrom("organization_invite_redemptions").select(["actor_id", "state"]).orderBy("actor_id").execute());
    const seat = (inviteId: string) => db.selectFrom("organization_invites").select(["use_count", "state"]).where("invite_id", "=", inviteId).executeTakeFirstOrThrow();

    it("keeps a replacement membership's team when the original link join finishes late", async () => {
      const groups = new TeamGroups(db);
      const repository = new PlatformOrganizationRepository(db);
      const { group } = await groups.create({ organizationId: org, name: "Finance", actorId: admin });
      const target = await link({ groupIds: [group.groupId] });
      const applicant = racer(1);
      const { join } = joining(async () => {
        await repository.applyMembership({ organizationId: org, actorId: applicant, membershipId: "orgmem_replacement",
          state: "active", role: "org:member", sourceUpdatedAt: new Date() });
        await groups.addMember({ organizationId: org, groupId: group.groupId, memberActorId: applicant, actorId: admin });
      });
      await join.accept(target.code, applicant);
      expect((await groups.list(org))[0]?.memberActorIds).toEqual([applicant]);
    });

    it("applies a link's team once when the matching membership arrives after the receipt", async () => {
      const groups = new TeamGroups(db);
      const { group } = await groups.create({ organizationId: org, name: "Finance", actorId: admin });
      const { code } = await link({ groupIds: [group.groupId] });
      const applicant = racer(1);
      expect((await joining().join.accept(code, applicant)).status).toBe("joined");
      const settle = () => db.transaction().execute(trx => settleLinkTeams(trx));
      expect(await settle()).toBe(0);
      await new PlatformOrganizationRepository(db).applyMembership({ organizationId: org, actorId: applicant,
        membershipId: `orgmem_${applicant}`, state: "active", role: "org:member", sourceUpdatedAt: new Date() });
      expect(await settle()).toBe(1);
      expect((await groups.list(org))[0]?.memberActorIds).toEqual([applicant]);
      await groups.removeMember({ organizationId: org, groupId: group.groupId, memberActorId: applicant, actorId: admin });
      expect(await settle()).toBe(0);
      expect((await groups.list(org))[0]?.memberActorIds).toEqual([]);
    });

    it("P0-4: one person accepting two links at once has one Clerk call open at a time and ends joined on one membership", async () => {
      let open = 0;
      let mostOpen = 0;
      const { join, added } = joining(async () => {
        open += 1;
        mostOpen = Math.max(mostOpen, open);
        await pause(20);
        open -= 1;
      });
      for (let round = 0; round < 4; round += 1) {
        const [first, second] = [await link(), await link()];
        const results = await Promise.all([join.accept(first.code, racer(round)), join.accept(second.code, racer(round))]);
        expect(results.map((result) => result.status)).toContain("joined");
        // The one that waited finishes on the membership the other made.
        expect((await join.accept(first.code, racer(round))).status).toBe("joined");
        expect((await join.accept(second.code, racer(round))).status).toBe("joined");
      }
      expect(mostOpen).toBe(1);
      expect(added).toHaveLength(4);
    });

    it("P1-3: sweepers expiring the same overdue approval requests at once return each seat once", async () => {
      const target = await link({ requireApproval: true, maxUses: 2, expiresInDays: 30 });
      let now = new Date();
      const join = new TeamJoin({ db, now: () => now });
      for (const index of [1, 2]) expect((await join.accept(target.code, racer(index))).status).toBe("awaiting_approval");
      expect(await seat(target.inviteId)).toEqual({ use_count: 2, state: "exhausted" });
      now = new Date(now.getTime() + 7 * 86_400_000 + 1_000);
      const expired = await Promise.all([join.expireApprovals(), join.expireApprovals(), join.expireApprovals()]);
      expect(expired.reduce((sum, count) => sum + count, 0)).toBe(2);
      expect(await seat(target.inviteId)).toEqual({ use_count: 0, state: "pending" });
      expect(await redemptionStates()).toEqual([{ actor_id: racer(1), state: "failed" }, { actor_id: racer(2), state: "failed" }]);
    });

    it("P1-3: an approval racing the expiry of the same request: one of them applies, and the seat count agrees with it", async () => {
      const outcomes = new Set<string>();
      for (let round = 0; round < 6; round += 1) {
        const target = await link({ requireApproval: true, maxUses: 1, expiresInDays: 30 });
        const start = new Date();
        const deadline = start.getTime() + 7 * 86_400_000;
        const { upstream } = joining();
        // The admin's request arrives just inside the deadline; the sweeper's clock is just past it.
        const deciding = new TeamJoin({ db, upstream, now: () => new Date(deadline - 1_000) });
        const sweeping = new TeamJoin({ db, upstream, now: () => new Date(deadline + 1_000) });
        expect((await new TeamJoin({ db, upstream, now: () => start }).accept(target.code, racer(round))).status).toBe("awaiting_approval");
        const [decision, expired] = await Promise.allSettled([
          deciding.decide({ organizationId: org, inviteId: target.inviteId, actorId: racer(round), revision: 1, decision: "approve", decidedBy: admin }),
          sweeping.expireApprovals(),
        ]);
        const row = await db.selectFrom("organization_invite_redemptions").select("state").where("invite_id", "=", target.inviteId).executeTakeFirstOrThrow();
        outcomes.add(row.state);
        if (row.state === "failed") {
          expect(decision.status).toBe("rejected");
          expect(expired).toMatchObject({ status: "fulfilled", value: 1 });
          expect(await seat(target.inviteId)).toEqual({ use_count: 0, state: "pending" });
        } else {
          expect(row.state).toBe("joined");
          expect(expired).toMatchObject({ status: "fulfilled", value: 0 });
          expect(await seat(target.inviteId)).toEqual({ use_count: 1, state: "exhausted" });
        }
      }
      expect([...outcomes].every((state) => state === "failed" || state === "joined")).toBe(true);
    });

    it("P1-5: adding someone to a team while their membership is ending leaves no team place behind", async () => {
      const repository = new PlatformOrganizationRepository(db);
      const composition = await createTeamOrg({
        env: { MATRIX_FLAGS: "all" }, db, resolveActor: async () => admin,
        organizations: { repository, projection: { isCurrentMember: async () => true, reconcile: async () => ({ verified: true, endedMemberships: [] }) } as never },
      });
      const groups = composition.groups!;
      const { group } = await groups.create({ organizationId: org, name: "Finance", actorId: admin });
      await db.insertInto("organization_memberships").values({
        organization_id: org, actor_id: racer(1), membership_id: "orgmem_leaving", role: "org:member", state: "active", membership_epoch: 1, source_updated_at: new Date(1_000),
      }).execute();
      await groups.addMember({ organizationId: org, groupId: group.groupId, memberActorId: racer(1), actorId: admin });
      const { group: other } = await groups.create({ organizationId: org, name: "Ops", actorId: admin });
      // Clerk's removal is being projected: its transaction is open and not yet committed.
      let release!: () => void;
      let entered!: () => void;
      const inside = new Promise<void>((resolve) => { entered = resolve; });
      const ending = repository.transaction(async (repo) => {
        await repo.applyMembership({ organizationId: org, actorId: racer(1), membershipId: "orgmem_leaving", role: "org:member", sourceUpdatedAt: new Date(), state: "removed" });
        entered();
        await new Promise<void>((resolve) => { release = resolve; });
      });
      await inside;
      const adding = groups.addMember({ organizationId: org, groupId: other.groupId, memberActorId: racer(1), actorId: admin });
      const settled = Promise.allSettled([adding]);
      await Promise.race([settled, pause(300)]);
      release();
      await ending;
      expect(await settled).toMatchObject([{ status: "rejected", reason: { code: "not_found" } }]);
      expect(await db.selectFrom("organization_group_members").select("group_id").where("actor_id", "=", racer(1)).execute()).toEqual([]);
      await composition.shutdown();
    });

    it("P1-7: a roster page read while a member joins comes from one snapshot: its epoch, members and count agree", async () => {
      const plain = new PlatformOrganizationRepository(db);
      let injected = false;
      const interleaved = db.withPlugin({
        transformQuery: (args) => args.node,
        // Right after the read's first statement returns, another connection commits a new member.
        transformResult: async (args) => {
          if (!injected && args.result.rows.length > 0) {
            injected = true;
            await plain.applyMembership({ organizationId: org, actorId: racer(1), membershipId: "orgmem_late", role: "org:member", sourceUpdatedAt: new Date(), state: "active" });
          }
          return args.result;
        },
      });
      const before = (await plain.getOrganization(org))!.membershipEpoch;
      const read = () => readTeamRoster(
        { repository: new PlatformOrganizationRepository(interleaved as never), projection: { isCurrentMember: async () => true } },
        { organizationId: org, actorId: admin },
      );
      const summary = (result: Awaited<ReturnType<typeof read>>) => (result.kind === "ok"
        ? { epoch: result.page.organization.membershipEpoch, members: result.page.members.map((member) => member.actorId), count: result.page.organization.memberCount }
        : result.kind);
      expect(summary(await read())).toEqual({ epoch: before, members: [admin], count: 1 });
      expect(injected).toBe(true);
      // The next read is a new snapshot: the new member, the new count and the new epoch together.
      expect(summary(await read())).toEqual({ epoch: before + 1, members: [admin, racer(1)], count: 2 });
    });

    it("P1-5: a replacement seen before its deletion webhook never inherits the previous membership's team", async () => {
      const repository = new PlatformOrganizationRepository(db);
      const composition = await createTeamOrg({
        env: { MATRIX_FLAGS: "all" }, db, resolveActor: async () => admin,
        organizations: { repository, projection: { isCurrentMember: async () => true, reconcile: async () => ({ verified: true, endedMemberships: [] }) } as never },
      });
      try {
        const groups = composition.groups!;
        const { group } = await groups.create({ organizationId: org, name: "Finance", actorId: admin });
        const actorId = racer(1);
        const membership = { organizationId: org, actorId, role: "org:member", state: "active" as const };
        await repository.applyMembership({ ...membership, membershipId: "orgmem_first", sourceUpdatedAt: new Date(1_000) });
        await groups.addMember({ organizationId: org, groupId: group.groupId, memberActorId: actorId, actorId: admin });
        await repository.applyMembership({ ...membership, membershipId: "orgmem_replacement", sourceUpdatedAt: new Date(3_000) });
        await repository.applyMembership({ ...membership, membershipId: "orgmem_first", sourceUpdatedAt: new Date(2_000), state: "removed" });
        expect((await groups.list(org))[0]?.memberActorIds).toEqual([]);
      } finally {
        await composition.shutdown();
      }
    });
  });

  it("concurrent new-invite requests for one code never store more than three in an hour", async () => {
    const { url } = await invites().createLink({ organizationId: org, organizationSlug: "race", actorId: admin, role: "org:member", groupIds: [], expiresInDays: 7, maxUses: 5, requireApproval: false });
    const code = url.split("/").pop()!;
    const join = new TeamJoin({ db });
    await Promise.all(Array.from({ length: 8 }, (_, index) => join.requestNew(code, `asker${index}@race.test`)));
    const rows = await db.selectFrom("organization_access_requests").select("request_id").where("kind", "=", "new_invite").execute();
    expect(rows).toHaveLength(3);
  });

  async function projectRequester(actorId: string) {
    await db.insertInto("organization_memberships").values({
      organization_id: org, actor_id: actorId, membership_id: `orgmem_${actorId}`, role: "org:member",
      state: "active", membership_epoch: 1, source_updated_at: new Date(),
    }).execute();
  }

  it("access requests: concurrent duplicates collapse to one, and approve vs deny has one winner", async () => {
    await bootstrapPlatformCollaborationDatabase(db as never);
    const scopeId = randomUUID();
    const requester = "user_requester000000000000";
    await db.insertInto("organization_memberships").values({
      organization_id: org, actor_id: requester, membership_id: "orgmem_req", role: "org:member", state: "active", membership_epoch: 1, source_updated_at: new Date(),
    }).execute();
    await sql`INSERT INTO collaboration_directory (scope_id, runtime_id, owner_id, kind, organization_id, audience, authority_generation, metadata_revision, last_event_id, updated_at, app_id, app_name, app_state)
      VALUES (${scopeId}, 'vps:owner', ${admin}, 'app', ${org}, 'current_membership', 1, 1, ${randomUUID()}, now(), 'expenses', 'Expenses', 'stopped')`.execute(db);
    const access = new TeamAppAccess({ db, isCurrentMember: async () => true });
    const created = await Promise.all(Array.from({ length: 6 }, () => access.createRequest({ actorId: requester, scopeId, level: "use" })));
    expect(new Set(created.map((request) => request.requestId)).size).toBe(1);
    const request = created[0]!;
    const decisions = await Promise.allSettled([
      access.decide({ actorId: admin, requestId: request.requestId, decision: "approve", revision: request.revision }),
      access.decide({ actorId: admin, requestId: request.requestId, decision: "deny", revision: request.revision }),
    ]);
    expect(decisions.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const row = await db.selectFrom("organization_access_requests").select(["state", "revision"]).where("request_id", "=", request.requestId).executeTakeFirstOrThrow();
    // The share is stopped, so a winning approve is an intent (`approving`), never `approved`.
    expect(["approving", "denied"]).toContain(row.state);
    expect(row.revision).toBe(request.revision + 1);
  });

  it("access requests: an approval settles exactly once against concurrent settles, a deny and the directory event", async () => {
    await bootstrapPlatformCollaborationDatabase(db as never);
    const access = new TeamAppAccess({ db, isCurrentMember: async () => true });
    const auditCount = async (scopeId: string, action: string) => Number((await db.selectFrom("organization_audit").select((eb) => eb.fn.countAll<string>().as("count"))
      .where("subject_ref", "=", scopeId).where("action", "=", action).executeTakeFirstOrThrow()).count);
    for (let round = 0; round < 6; round += 1) {
      const scopeId = randomUUID();
      const requester = `user_settle${String(round).padStart(15, "0")}`;
      await projectRequester(requester);
      await sql`INSERT INTO collaboration_directory (scope_id, runtime_id, owner_id, kind, organization_id, audience, authority_generation, metadata_revision, last_event_id, updated_at, app_id, app_name, app_state)
        VALUES (${scopeId}, 'vps:owner', ${admin}, 'app', ${org}, NULL, 1, 1, ${randomUUID()}, now(), 'expenses', 'Expenses', 'stopped')`.execute(db);
      const request = await access.createRequest({ actorId: requester, scopeId, level: "use" });
      const approving = await access.decide({ actorId: admin, requestId: request.requestId, decision: "approve", revision: request.revision });
      expect(approving.state).toBe("approving");
      await Promise.allSettled([
        sql`UPDATE collaboration_directory SET app_state = 'active', audience = 'current_membership' WHERE scope_id = ${scopeId}`.execute(db),
        access.settleActivations({ scopeId }),
        access.decide({ actorId: admin, requestId: request.requestId, decision: "deny", revision: approving.revision }),
        access.settleActivations({ scopeId }),
        access.settleActivations({ ownerId: admin }),
      ]);
      await access.settleActivations({ scopeId });
      const row = await db.selectFrom("organization_access_requests").select(["state", "revision"]).where("request_id", "=", request.requestId).executeTakeFirstOrThrow();
      expect(["approved", "denied"]).toContain(row.state);
      expect(row.revision).toBe(request.revision + 2);
      expect(await auditCount(scopeId, "team.access_request.approved")).toBe(row.state === "approved" ? 1 : 0);
      expect(await auditCount(scopeId, "team.access_request.denied")).toBe(row.state === "denied" ? 1 : 0);
    }
  });

  describe("access requests: an approval never settles against a share that has stopped (codex #4128 r2 P1-6)", () => {
    const requester = "user_requester000000000000";
    /** A request the owner approved while the share was off (`approving`), with the share now on again. */
    async function approvingOnALiveShare() {
      await projectRequester(requester);
      await bootstrapPlatformCollaborationDatabase(db as never);
      const scopeId = randomUUID();
      await sql`INSERT INTO collaboration_directory (scope_id, runtime_id, owner_id, kind, organization_id, audience, authority_generation, metadata_revision, last_event_id, updated_at, app_id, app_name, app_state)
        VALUES (${scopeId}, 'vps:owner', ${admin}, 'app', ${org}, NULL, 1, 1, ${randomUUID()}, now(), 'expenses', 'Expenses', 'stopped')`.execute(db);
      const access = new TeamAppAccess({ db, isCurrentMember: async () => true });
      const request = await access.createRequest({ actorId: requester, scopeId, level: "use" });
      const approving = await access.decide({ actorId: admin, requestId: request.requestId, decision: "approve", revision: request.revision });
      expect(approving.state).toBe("approving");
      await sql`UPDATE collaboration_directory SET app_state = 'active', audience = 'current_membership' WHERE scope_id = ${scopeId}`.execute(db);
      return { access, scopeId, requestId: request.requestId };
    }
    const stop = (executor: Kysely<TeamOrgDatabase>, scopeId: string) =>
      sql`UPDATE collaboration_directory SET app_state = 'stopped', audience = NULL WHERE scope_id = ${scopeId}`.execute(executor);
    const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
    /** Opens a transaction, runs `work` in it and keeps it open until `release()`. */
    function holdOpen(work: (trx: Kysely<TeamOrgDatabase>) => Promise<unknown>) {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let entered!: () => void;
      const inside = new Promise<void>((resolve) => { entered = resolve; });
      const done = db.transaction().execute(async (trx) => { await work(trx); entered(); await gate; });
      return { inside, release, done };
    }
    const state = async (requestId: string) => (await db.selectFrom("organization_access_requests").select("state").where("request_id", "=", requestId).executeTakeFirstOrThrow()).state;

    it("a stop that is committing wins: the request stays approving and no approval is audited", async () => {
      const { access, scopeId, requestId } = await approvingOnALiveShare();
      const stopping = holdOpen((trx) => stop(trx, scopeId)); // the directory event's transaction, not yet committed
      await stopping.inside;
      const settling = access.settleActivations({ scopeId });
      await Promise.race([settling, pause(400)]);
      stopping.release();
      await stopping.done;
      expect(await settling).toBe(0);
      expect(await state(requestId)).toBe("approving");
      expect(await db.selectFrom("organization_audit").select("action").where("subject_ref", "=", scopeId).execute()).toEqual([]);
    });

    it("a settle that is waiting on the request holds the share: the stop commits only after the approval", async () => {
      const { access, scopeId, requestId } = await approvingOnALiveShare();
      // Another writer holds the request row, so the settle has checked the share and waits for the request.
      const holder = holdOpen((trx) => sql`SELECT 1 FROM organization_access_requests WHERE request_id = ${requestId} FOR UPDATE`.execute(trx));
      await holder.inside;
      const settling = access.settleActivations({ scopeId });
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await sql<{ waiting: number }>`SELECT count(*)::int AS waiting FROM pg_locks w WHERE NOT w.granted AND w.pid IN (
          SELECT l.pid FROM pg_locks l JOIN pg_class c ON c.oid = l.relation JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema())`.execute(db);
        if (waiting.rows[0]!.waiting > 0) break;
        await pause(20);
      }
      // Observe the state inside the stopping transaction, immediately after it obtains the
      // directory lock. Client promises on independent connections can resolve in either order.
      const stopped = db.transaction().execute(async (trx) => {
        await stop(trx, scopeId);
        return trx.selectFrom("organization_access_requests").select("state")
          .where("request_id", "=", requestId).executeTakeFirstOrThrow();
      });
      await Promise.race([stopped, pause(400)]);
      holder.release();
      await holder.done;
      expect(await settling).toBe(1);
      expect(await stopped).toEqual({ state: "approved" });
      expect(await state(requestId)).toBe("approved");
    });
  });

  it("access requests: two approvals of a live share at one revision record one decision and one audit entry", async () => {
    await bootstrapPlatformCollaborationDatabase(db as never);
    const scopeId = randomUUID();
    // Asked while the share was off; the share is on again by the time the owner approves.
    await sql`INSERT INTO collaboration_directory (scope_id, runtime_id, owner_id, kind, organization_id, audience, authority_generation, metadata_revision, last_event_id, updated_at, app_id, app_name, app_state)
      VALUES (${scopeId}, 'vps:owner', ${admin}, 'app', ${org}, NULL, 1, 1, ${randomUUID()}, now(), 'expenses', 'Expenses', 'stopped')`.execute(db);
    const access = new TeamAppAccess({ db, isCurrentMember: async () => true });
    await projectRequester("user_requester000000000000");
    const request = await access.createRequest({ actorId: "user_requester000000000000", scopeId, level: "use" });
    await sql`UPDATE collaboration_directory SET app_state = 'active', audience = 'current_membership' WHERE scope_id = ${scopeId}`.execute(db);
    const decisions = await Promise.allSettled(Array.from({ length: 4 }, () =>
      access.decide({ actorId: admin, requestId: request.requestId, decision: "approve", revision: request.revision })));
    expect(decisions.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const audit = await db.selectFrom("organization_audit").select("action").where("subject_ref", "=", scopeId).execute();
    expect(audit).toEqual([{ action: "team.access_request.approved" }]);
    expect((await db.selectFrom("organization_access_requests").select(["state", "revision"]).where("request_id", "=", request.requestId).executeTakeFirstOrThrow()))
      .toEqual({ state: "approved", revision: request.revision + 1 });
  });

  it("deny and revoke of the same invite at once both finish (one lock order, no deadlock)", async () => {
    const service = invites();
    const { join } = joining();
    for (let round = 0; round < 5; round += 1) {
      const { url, invite } = await service.createLink({ organizationId: org, organizationSlug: "race", actorId: admin, role: "org:member", groupIds: [], expiresInDays: 7, maxUses: 5, requireApproval: true });
      const requester = `user_waiting${String(round).padStart(14, "0")}`;
      expect((await join.accept(url.split("/").pop()!, requester)).status).toBe("awaiting_approval");
      // The deny carries the waiting join's revision, so it is a real contender and not a stale write.
      const waiting = await db.selectFrom("organization_invite_redemptions").select("revision").where("invite_id", "=", invite.inviteId).where("actor_id", "=", requester).executeTakeFirstOrThrow();
      const results = await Promise.allSettled([
        join.decide({ organizationId: org, inviteId: invite.inviteId, actorId: requester, revision: Number(waiting.revision), decision: "deny", decidedBy: admin }),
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
