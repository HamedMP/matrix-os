import { hashInviteCode } from "../../../packages/platform/src/team/invite-codes.js";
import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AcceptInviteResultSchema,
  CreateEmailInvitesResultSchema,
  CreateInviteLinkResultSchema,
  InviteLandingSchema,
  JoinRequestPageSchema,
  OrganizationGroupListSchema,
  OrganizationGroupSchema,
  OrganizationInviteListSchema,
} from "../../../packages/contracts/src/team-org.js";
import { applyClerkOrganizationEvent } from "../../../packages/platform/src/organizations/commands.js";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { createOrganizationMembershipProjection } from "../../../packages/platform/src/organizations/projection.js";
import { PlatformOrganizationRepository } from "../../../packages/platform/src/organizations/repository.js";
import { bootstrapTeamOrgDatabase, type TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { mirrorClerkInvitation } from "../../../packages/platform/src/team/invitation-mirror.js";
import type { JoinUpstream } from "../../../packages/platform/src/team/join.js";
import { createTeamOrg } from "../../../packages/platform/src/team/wiring.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

const org = "org_2join00000000000000000001";
const admin = "user_admin00000000000000000";
const member = "user_member0000000000000000";
const newcomer = "user_newcomer00000000000000";

describe("Join page and acceptance (spec 2789 A3)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<TeamOrgDatabase>;
  let projection: ReturnType<typeof createOrganizationMembershipProjection>;
  let repository: PlatformOrganizationRepository;
  let clock: Date;
  let actor: string | null;
  let env: NodeJS.ProcessEnv;
  let upstreamMembers: string[];
  /** When Clerk created each membership; one missing here existed long before any join. */
  let clerkCreatedAt: Map<string, Date>;
  /** Clerk's id for each membership it made during a test; an older one is `orgmem_<actor>`. */
  let clerkIds: Map<string, string>;
  const membershipId = (actorId: string) => clerkIds.get(actorId) ?? `orgmem_${actorId}`;
  let revokeAtClerk: ReturnType<typeof vi.fn>;
  let clerk: JoinUpstream & { createMembership: ReturnType<typeof vi.fn>; listVerifiedEmails: ReturnType<typeof vi.fn>; removeMembership: ReturnType<typeof vi.fn>; getMembership: ReturnType<typeof vi.fn> };
  const legacyCode = "A".repeat(22);

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<TeamOrgDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    await bootstrapTeamOrgDatabase(db);
    clock = new Date("2026-12-08T03:00:00.000Z");
    upstreamMembers = [admin, member];
    clerkIds = new Map();
    clerkCreatedAt = new Map();
    // One repository for the projection and the Team composition, as in production.
    repository = new PlatformOrganizationRepository(db, { now: () => clock });
    projection = createOrganizationMembershipProjection({
      repository, now: () => clock,
      upstream: {
        listOrganizationsForActor: async (actorId) => (upstreamMembers.includes(actorId) ? [org] : []),
        listMembers: async () => ({
          organization: { organizationId: org, name: "Northwind", slug: "northwind", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
          members: upstreamMembers.map((actorId) => ({ membershipId: membershipId(actorId), actorId, role: actorId === admin ? "org:admin" : "org:member", sourceUpdatedAt: clerkCreatedAt.get(actorId) ?? new Date(1_000), createdAt: clerkCreatedAt.get(actorId) })),
        }),
      },
    });
    await projection.reconcile(org);
    actor = admin;
    env = { MATRIX_FLAGS: "all", MATRIX_APP_ORIGIN: "https://app.matrix-os.com" };

    revokeAtClerk = vi.fn(async () => undefined);
    clerk = {
      createMembership: vi.fn(async (_org: string, actorId: string) => {
        const created = !upstreamMembers.includes(actorId);
        if (created) { upstreamMembers.push(actorId); clerkCreatedAt.set(actorId, clock); clerkIds.set(actorId, `orgmem_made${clerkIds.size + 1}`); }
        return { created, membershipId: membershipId(actorId) };
      }),
      removeMembership: vi.fn(async (_org: string, actorId: string) => { upstreamMembers = upstreamMembers.filter((id) => id !== actorId); }),
      getMembership: vi.fn(async (_org: string, actorId: string) => (upstreamMembers.includes(actorId) ? { membershipId: membershipId(actorId), createdAt: clerkCreatedAt.get(actorId) ?? new Date(0) } : null)),
      listVerifiedEmails: vi.fn(async () => ["ava@northwind.test"]),
    };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await projection.shutdown();
    await destroyTestPlatformDb(fixture.db);
  });

  async function app() {
    const composition = await createTeamOrg({
      env, db, organizations: { repository, projection },
      resolveActor: async () => actor, now: () => clock,
      resolveMemberProfiles: async (ids) => new Map(ids.map((id) => [id, { displayName: id === admin ? "Rosa" : "Someone" }])),
      inviteUpstream: { createInvitation: async ({ matrixInviteId }) => {
        await db.updateTable("organization_invites").set({ code_hash: hashInviteCode(legacyCode) }).where("invite_id", "=", matrixInviteId).execute();
        return { invitationId: "orginv_legacy" };
      }, revokeInvitation: (...args: unknown[]) => revokeAtClerk(...args) as Promise<void> },
      joinUpstream: clerk,
      removeMember: clerk.removeMembership,
    });
    const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => composition.routes.request(path, {
      method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } }),
    });
    return { composition, call };
  }

  async function createLink(call: Awaited<ReturnType<typeof app>>["call"], body: Record<string, unknown> = {}) {
    actor = admin;
    const result = CreateInviteLinkResultSchema.parse(await (await call("POST", `/api/organizations/${org}/invite-links`, body)).json());
    return { code: result.url.split("/").pop()!, inviteId: result.invite.inviteId };
  }

  it("landing returns only bounded display fields for a valid link", async () => {
    const { call } = await app();
    const { code } = await createLink(call, { maxUses: 2 });
    actor = null;
    const response = await call("POST", "/api/join/landing", { code });
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(InviteLandingSchema.parse(await response.json())).toEqual({ state: "valid", kind: "link", organizationName: "Northwind", inviterName: "Rosa", role: "org:member", requiresApproval: false });
  });

  it("landing explains expired invites and gives one generic answer for revoked and unknown codes", async () => {
    const { call } = await app();
    const expired = await createLink(call, { expiresInDays: 1 });
    const revoked = await createLink(call);
    await call("DELETE", `/api/organizations/${org}/invites/${revoked.inviteId}`);
    clock = new Date(clock.getTime() + 2 * 86_400_000);
    actor = null;
    expect(await (await call("POST", "/api/join/landing", { code: expired.code })).json()).toEqual({ state: "expired", organizationName: "Northwind" });
    expect(await (await call("POST", "/api/join/landing", { code: revoked.code })).json()).toEqual({ state: "invalid" });
    expect(await (await call("POST", "/api/join/landing", { code: "A".repeat(22) })).json()).toEqual({ state: "invalid" });
    expect((await call("POST", "/api/join/landing", { code: "short" })).status).toBe(422);
  });

  it("rate-limits the public landing per code", async () => {
    const { call } = await app();
    const { code } = await createLink(call);
    actor = null;
    const statuses = [];
    for (let index = 0; index < 11; index += 1) statuses.push((await call("POST", "/api/join/landing", { code })).status);
    expect(statuses.slice(0, 10).every((status) => status === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it("accepting a link joins through Clerk, applies the invite's team, and a replay takes no second seat", async () => {
    const { call } = await app();
    const group = OrganizationGroupSchema.parse(await (await call("POST", `/api/organizations/${org}/groups`, { name: "Finance" })).json());
    const { code, inviteId } = await createLink(call, { maxUses: 3, groupIds: [group.groupId] });
    actor = newcomer;
    const first = AcceptInviteResultSchema.parse(await (await call("POST", "/api/join/accept", { code })).json());
    const second = AcceptInviteResultSchema.parse(await (await call("POST", "/api/join/accept", { code })).json());
    expect(first).toEqual({ status: "joined", organizationId: org, organizationName: "Northwind" });
    expect(second.status).toBe("joined");
    expect(clerk.createMembership).toHaveBeenCalledTimes(1);
    expect(clerk.createMembership).toHaveBeenCalledWith(org, newcomer, "org:member");
    const invite = await db.selectFrom("organization_invites").select("use_count").where("invite_id", "=", inviteId).executeTakeFirstOrThrow();
    expect(invite.use_count).toBe(1);
    actor = admin;
    const groups = OrganizationGroupListSchema.parse(await (await call("GET", `/api/organizations/${org}/groups`)).json());
    expect(groups.groups[0]!.memberActorIds).toContain(newcomer);
  });

  it("an approval link waits for an admin; the decision applies once and members cannot decide", async () => {
    const { call } = await app();
    const { code, inviteId } = await createLink(call, { requireApproval: true });
    actor = newcomer;
    expect(await (await call("POST", "/api/join/accept", { code })).json()).toEqual({ status: "awaiting_approval", organizationName: "Northwind" });
    expect(clerk.createMembership).not.toHaveBeenCalled();
    actor = member;
    expect((await call("POST", `/api/organizations/${org}/invites/${inviteId}/decide`, { decision: "approve", actorId: newcomer, revision: 1 })).status).toBe(403);
    actor = admin;
    expect((await call("POST", `/api/organizations/${org}/invites/${inviteId}/decide`, { decision: "approve", actorId: newcomer, revision: 1 })).status).toBe(200);
    expect((await call("POST", `/api/organizations/${org}/invites/${inviteId}/decide`, { decision: "deny", actorId: newcomer, revision: 2 })).status).toBe(409);
    expect(clerk.createMembership).toHaveBeenCalledTimes(1);
    expect((await call("POST", `/api/organizations/${org}/invites/${inviteId}/decide`, { decision: "maybe", actorId: newcomer, revision: 2 })).status).toBe(422);
    // #4126: the decision is in the org's audit history, with who decided and for whom; the lost race adds nothing.
    const audit = await db.selectFrom("organization_audit").select(["action", "actor_id", "subject_ref", "detail"]).where("action", "like", "team.join.%").execute();
    expect(audit).toEqual([{ action: "team.join.approved", actor_id: admin, subject_ref: inviteId, detail: { applicant: newcomer } }]);
  });

  it("a verified email and Matrix code cannot create a membership for a Clerk invitation", async () => {
    const { call } = await app();
    await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:admin" });
    const code = legacyCode;
    actor = newcomer;
    expect((await (await call("POST", "/api/join/accept", { code })).json()).status).toBe("pending");
    expect(clerk.createMembership).not.toHaveBeenCalled();
  });

  it("recovers a lost link creation response by reading Clerk membership", async () => {
    const { call } = await app();
    const { code } = await createLink(call);
    clerk.createMembership.mockImplementationOnce(async () => {
      upstreamMembers.push(newcomer);
      throw new Error("response lost");
    });
    actor = newcomer;
    expect((await (await call("POST", "/api/join/accept", { code })).json()).status).toBe("joined");
    expect(clerk.getMembership).toHaveBeenCalledWith(org, newcomer);
    expect(clerk.createMembership).toHaveBeenCalledTimes(1);
  });

  it("a Clerk outage leaves the join pending; after 5 failed retries it fails and the seat comes back", async () => {
    const { call, composition } = await app();
    const { code, inviteId } = await createLink(call, { maxUses: 1 });
    clerk.createMembership.mockRejectedValue(new Error("Clerk upstream responded 503"));
    actor = newcomer;
    expect(await (await call("POST", "/api/join/accept", { code })).json()).toEqual({ status: "pending", organizationName: "Northwind" });
    // Each claim holds a 60 s lease; retries happen after it.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      clock = new Date(clock.getTime() + 61_000);
      await composition.join!.retryAwaitingUpstream();
    }
    clock = new Date(clock.getTime() + 61_000);
    expect(await composition.join!.retryAwaitingUpstream()).toEqual({ retried: 0, failed: 1 });
    const redemption = await db.selectFrom("organization_invite_redemptions").select("state").executeTakeFirstOrThrow();
    expect(redemption.state).toBe("failed");
    const invite = await db.selectFrom("organization_invites").select(["use_count", "state"]).where("invite_id", "=", inviteId).executeTakeFirstOrThrow();
    expect(invite).toEqual({ use_count: 0, state: "pending" });
  });

  it("does not spend a sweep slot on a link blocked by another in-flight join", async () => {
    const { call, composition } = await app();
    const [blocked, inFlight, eligible] = [await createLink(call), await createLink(call), await createLink(call)];
    const other = "user_other000000000000000000";
    await db.insertInto("organization_invite_redemptions").values([
      { invite_id: blocked.inviteId, actor_id: newcomer, state: "awaiting_upstream", updated_at: new Date(clock.getTime() - 70_000) },
      { invite_id: inFlight.inviteId, actor_id: newcomer, state: "awaiting_upstream", attempts: 1, updated_at: clock },
      { invite_id: eligible.inviteId, actor_id: other, state: "awaiting_upstream", updated_at: new Date(clock.getTime() - 65_000) },
    ]).execute();
    expect(await composition.join!.retryAwaitingUpstream(1)).toEqual({ retried: 1, failed: 0 });
    expect(clerk.createMembership).toHaveBeenCalledExactlyOnceWith(org, other, "org:member");
  });

  it("request-new answers 202 every time, and the 4th request in an hour stores nothing", async () => {
    const { call } = await app();
    const { code } = await createLink(call);
    actor = null;
    for (const email of ["a@x.test", "b@x.test", "c@x.test", "d@x.test"]) {
      const response = await call("POST", "/api/join/request", { code, email });
      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ accepted: true });
    }
    expect((await call("POST", "/api/join/request", { code: "B".repeat(22), email: "e@x.test" })).status).toBe(202);
    const stored = await db.selectFrom("organization_access_requests").select("requester_email").execute();
    expect(stored.map((row) => row.requester_email).sort()).toEqual(["a@x.test", "b@x.test", "c@x.test"]);
  });

  it("public join routes answer 503 while the team gate is closed", async () => {
    env = { MATRIX_FLAGS: "studio_v2" };
    const { call } = await app();
    expect((await call("POST", "/api/join/landing", { code: "A".repeat(22) })).status).toBe(503);
    expect((await call("POST", "/api/join/request", { code: "A".repeat(22), email: "a@x.test" })).status).toBe(503);
  });

  describe("review fixes (#4126)", () => {
    it("never returns a seat while a claimed Clerk call is still inside its lease", async () => {
      const { call, composition } = await app();
      const { code } = await createLink(call, { maxUses: 1 });
      clerk.createMembership.mockRejectedValue(new Error("Clerk upstream responded 503"));
      actor = newcomer;
      await call("POST", "/api/join/accept", { code });
      await db.updateTable("organization_invite_redemptions").set({ attempts: 5 }).execute();
      // Inside the lease of the last claim: nothing fails yet.
      expect(await composition.join!.retryAwaitingUpstream()).toEqual({ retried: 0, failed: 0 });
      clock = new Date(clock.getTime() + 61_000);
      expect(await composition.join!.retryAwaitingUpstream()).toEqual({ retried: 0, failed: 1 });
    });

    it("a revoked link admits nobody, even a join that was waiting on Clerk", async () => {
      const { call, composition } = await app();
      const { code, inviteId } = await createLink(call, { maxUses: 3 });
      clerk.createMembership.mockRejectedValueOnce(new Error("Clerk upstream responded 503"));
      actor = newcomer;
      expect((await (await call("POST", "/api/join/accept", { code })).json()).status).toBe("pending");
      actor = admin;
      await call("DELETE", `/api/organizations/${org}/invites/${inviteId}`);
      clock = new Date(clock.getTime() + 61_000);
      actor = newcomer;
      await call("POST", "/api/join/accept", { code });
      await composition.join!.retryAwaitingUpstream();
      expect(clerk.createMembership).toHaveBeenCalledTimes(1);
      const redemption = await db.selectFrom("organization_invite_redemptions").select("state").executeTakeFirstOrThrow();
      expect(redemption.state).toBe("failed");
    });

    it("an existing member's replay does not approve a join that waits for an admin", async () => {
      const { call } = await app();
      const group = OrganizationGroupSchema.parse(await (await call("POST", `/api/organizations/${org}/groups`, { name: "Finance" })).json());
      const { code } = await createLink(call, { requireApproval: true, groupIds: [group.groupId] });
      actor = newcomer;
      expect((await (await call("POST", "/api/join/accept", { code })).json()).status).toBe("awaiting_approval");
      upstreamMembers.push(newcomer);
      await projection.reconcile(org);
      expect((await (await call("POST", "/api/join/accept", { code })).json()).status).toBe("joined");
      const redemption = await db.selectFrom("organization_invite_redemptions").select("state").executeTakeFirstOrThrow();
      expect(redemption.state).toBe("awaiting_approval");
      actor = admin;
      const groups = OrganizationGroupListSchema.parse(await (await call("GET", `/api/organizations/${org}/groups`)).json());
      expect(groups.groups[0]!.memberActorIds).not.toContain(newcomer);
    });

  });

  describe("cross-review fixes (#4128)", () => {
    type Call = Awaited<ReturnType<typeof app>>["call"];
    const applicant = (index: number) => `user_applicant${String(index).padStart(14, "0")}`;
    const accept = async (call: Call, code: string) => (await call("POST", "/api/join/accept", { code })).json() as Promise<{ status: string }>;
    const redemptions = () => db.selectFrom("organization_invite_redemptions").select(["actor_id", "state"]).execute();
    const teamMembers = () => db.selectFrom("organization_group_members").select("actor_id").execute();
    it("does not offer removal for an unrelated membership with the same verified email as a revoked invite", async () => {
      const { call } = await app();
      const [invite] = CreateEmailInvitesResultSchema.parse(await (await call("POST", `/api/organizations/${org}/invites`, {
        emailAddresses: ["ava@northwind.test"], role: "org:member",
      })).json()).invites;
      const createdAt = new Date(invite!.createdAt);
      await mirrorClerkInvitation(db, { invitationId: "orginv_legacy", organizationId: org, emailAddress: "ava@northwind.test",
        role: "org:member", status: "revoked", createdAt, sourceUpdatedAt: new Date(clock.getTime() + 1), expiresAt: new Date(invite!.expiresAt) });
      clock = new Date(clock.getTime() + 60_000);
      upstreamMembers.push(newcomer);
      clerkCreatedAt.set(newcomer, clock);
      await projection.reconcile(org);

      const roster = await (await call("GET", `/api/organizations/${org}/team`)).json();
      const entry = roster.members.find((row: { actorId: string }) => row.actorId === newcomer);
      expect(entry).toBeDefined();
      expect(entry.joinedAfterInviteRevoked).toBeUndefined();
      expect((await call("POST", `/api/organizations/${org}/team/members/${newcomer}/remove`, {
        membershipId: membershipId(newcomer),
      })).status).toBe(409);
      expect(clerk.removeMembership).not.toHaveBeenCalled();
    });

    it("keeps Clerk revoke evidence when the newer acceptance is delivered first", async () => {
      const { call } = await app();
      const [invite] = CreateEmailInvitesResultSchema.parse(await (await call("POST", `/api/organizations/${org}/invites`, {
        emailAddresses: ["ava@northwind.test"], role: "org:member",
      })).json()).invites;
      const createdAt = new Date(invite!.createdAt);
      clock = new Date(createdAt.getTime() + 2_000);
      upstreamMembers.push(newcomer);
      clerkCreatedAt.set(newcomer, clock);
      await projection.reconcile(org);
      const snapshot = { invitationId: "orginv_legacy", organizationId: org, emailAddress: "ava@northwind.test",
        role: "org:member", createdAt, expiresAt: new Date(invite!.expiresAt) };
      await mirrorClerkInvitation(db, { ...snapshot, status: "accepted", actorId: newcomer, sourceUpdatedAt: new Date(clock.getTime() + 1_000) });
      await mirrorClerkInvitation(db, { ...snapshot, status: "revoked", sourceUpdatedAt: new Date(clock.getTime() - 1_000) });

      const roster = await (await call("GET", `/api/organizations/${org}/team`)).json();
      expect(roster.members).toContainEqual(expect.objectContaining({ actorId: newcomer, joinedAfterInviteRevoked: {
        label: "Joined after their invite was revoked", membershipId: membershipId(newcomer),
      } }));
      expect(await db.selectFrom("organization_invites").select("state").where("invite_id", "=", invite!.inviteId).executeTakeFirst())
        .toEqual({ state: "exhausted" });
    });

    it("keeps a Clerk member admitted after revocation and lets only an admin remove that membership", async () => {
      const { call } = await app();
      const group = OrganizationGroupSchema.parse(await (await call("POST", `/api/organizations/${org}/groups`, { name: "Finance" })).json());
      const link = await createLink(call, { maxUses: 3, groupIds: [group.groupId] });
      let answer!: () => void;
      clerk.createMembership.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => { answer = resolve; });
        clock = new Date(clock.getTime() + 100);
        clerkCreatedAt.set(newcomer, clock);
        upstreamMembers.push(newcomer);
        return { membershipId: membershipId(newcomer) };
      });
      actor = newcomer;
      const accepting = call("POST", "/api/join/accept", { code: link.code });
      await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
      actor = admin;
      await call("DELETE", `/api/organizations/${org}/invites/${link.inviteId}`);
      answer();
      expect(await (await accepting).json()).toMatchObject({ status: "joined" });
      expect(await teamMembers()).toEqual([]);
      expect(await projection.isCurrentMember({ organizationId: org, actorId: newcomer })).toBe(true);
      expect(clerk.removeMembership).not.toHaveBeenCalled();
      const path = `/api/organizations/${org}/team/members/${newcomer}/remove`;
      const roster = async () => (await (await call("GET", `/api/organizations/${org}/team`)).json()).members;
      expect(await roster()).toContainEqual(expect.objectContaining({
        actorId: newcomer, joinedAfterInviteRevoked: { label: "Joined after their invite was revoked", membershipId: membershipId(newcomer) },
      }));
      actor = member;
      expect(await roster()).not.toContainEqual(expect.objectContaining({ joinedAfterInviteRevoked: expect.anything() }));
      expect((await call("POST", path, { membershipId: membershipId(newcomer) })).status).toBe(403);
      actor = admin;
      expect((await call("POST", path, { membershipId: "orgmem_other" })).status).toBe(409);
      expect((await call("POST", path, { membershipId: membershipId(newcomer), extra: "x".repeat(1500) })).status).toBe(413);
      expect((await call("POST", path, { membershipId: membershipId(newcomer) })).status).toBe(200);
      expect((await call("POST", path, { membershipId: membershipId(newcomer) })).status).toBe(200);
      expect(clerk.removeMembership).toHaveBeenCalledExactlyOnceWith(org, newcomer);
      expect(await db.selectFrom("organization_audit").select("action").where("action", "=", "team.member.removal_requested").execute())
        .toEqual([{ action: "team.member.removal_requested" }]);
    });

    it("P0-3: admins page through the people waiting for approval, even on a used-up link", async () => {
      const { call } = await app();
      const { code, inviteId } = await createLink(call, { requireApproval: true, maxUses: 3 });
      const firstAt = new Date(clock.getTime() + 1_000).toISOString();
      for (const index of [1, 2, 3]) {
        actor = applicant(index);
        clock = new Date(clock.getTime() + 1_000);
        expect((await accept(call, code)).status).toBe("awaiting_approval");
      }
      actor = member;
      expect((await call("GET", `/api/organizations/${org}/join-requests`)).status).toBe(403);
      actor = admin;
      // The link is used up, so it sits in the capped invite history; the people waiting are still listed.
      expect((await db.selectFrom("organization_invites").select("state").where("invite_id", "=", inviteId).executeTakeFirstOrThrow()).state).toBe("exhausted");
      const first = JoinRequestPageSchema.parse(await (await call("GET", `/api/organizations/${org}/join-requests?limit=2`)).json());
      expect(first.requests.map((request) => request.actorId)).toEqual([applicant(1), applicant(2)]);
      expect(first.requests[0]).toEqual({ inviteId, actorId: applicant(1), displayName: "Someone", label: `Link no-${code.slice(0, 4)}`, role: "org:member", requestedAt: firstAt, revision: 1 });
      const second = JoinRequestPageSchema.parse(await (await call("GET", `/api/organizations/${org}/join-requests?limit=2&cursor=${first.nextCursor}`)).json());
      expect(second.requests.map((request) => request.actorId)).toEqual([applicant(3)]);
      expect(second.nextCursor).toBeUndefined();
      expect((await call("GET", `/api/organizations/${org}/join-requests?limit=0`)).status).toBe(422);
      expect((await call("GET", `/api/organizations/${org}/join-requests?cursor=!!`)).status).toBe(422);
    });

    it("P0-3: a decision applies only at the request's current revision", async () => {
      const { call } = await app();
      const { code, inviteId } = await createLink(call, { requireApproval: true });
      actor = newcomer;
      await accept(call, code);
      actor = admin;
      const decide = (body: Record<string, unknown>) => call("POST", `/api/organizations/${org}/invites/${inviteId}/decide`, { decision: "approve", actorId: newcomer, ...body });
      expect((await decide({ revision: 7 })).status).toBe(409);
      expect((await decide({})).status).toBe(422);
      expect(clerk.createMembership).not.toHaveBeenCalled();
      expect((await decide({ revision: 1 })).status).toBe(200);
      expect(JoinRequestPageSchema.parse(await (await call("GET", `/api/organizations/${org}/join-requests`)).json()).requests).toEqual([]);
    });

    it("P1-3: turning invite links off stops link landing, accept, retries and the queue; email invites keep working", async () => {
      const { call } = await app();
      const link = await createLink(call, { maxUses: 3 });
      await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:member" });
      const emailCode = legacyCode;
      clerk.createMembership.mockRejectedValueOnce(new Error("Clerk upstream responded 503"));
      actor = applicant(1);
      expect((await accept(call, link.code)).status).toBe("pending");
      env = { ...env, MATRIX_FLAGS: "all,-team_invite_links" };
      const off = await app();
      actor = null;
      expect((await off.call("POST", "/api/join/landing", { code: link.code })).status).toBe(503);
      expect(await (await off.call("POST", "/api/join/landing", { code: emailCode })).json()).toMatchObject({ state: "valid", kind: "email" });
      actor = applicant(1);
      expect((await off.call("POST", "/api/join/accept", { code: link.code })).status).toBe(503);
      clock = new Date(clock.getTime() + 61_000);
      expect(await off.composition.join!.retryAwaitingUpstream()).toEqual({ retried: 0, failed: 0 });
      expect(clerk.createMembership).toHaveBeenCalledTimes(1);
      actor = admin;
      expect((await off.call("GET", `/api/organizations/${org}/join-requests`)).status).toBe(503);
      actor = newcomer;
      expect((await accept(off.call, emailCode)).status).toBe("pending");
    });

    it("P1-4: after a failed join the same person can try again while the invite is still live", async () => {
      const { call, composition } = await app();
      const { code, inviteId } = await createLink(call, { maxUses: 1 });
      clerk.createMembership.mockRejectedValueOnce(new Error("Clerk upstream responded 503"));
      actor = newcomer;
      expect((await accept(call, code)).status).toBe("pending");
      await db.updateTable("organization_invite_redemptions").set({ attempts: 5 }).execute();
      clock = new Date(clock.getTime() + 61_000);
      expect(await composition.join!.retryAwaitingUpstream()).toEqual({ retried: 0, failed: 1 });
      expect((await accept(call, code)).status).toBe("joined");
      expect(await db.selectFrom("organization_invite_redemptions").select(["state", "attempts"]).executeTakeFirstOrThrow()).toEqual({ state: "joined", attempts: 1 });
      expect(await db.selectFrom("organization_invites").select(["use_count", "state"]).where("invite_id", "=", inviteId).executeTakeFirstOrThrow()).toEqual({ use_count: 1, state: "exhausted" });
    });

    it("P1-4: a failed join stays failed once its invite is gone", async () => {
      const { call, composition } = await app();
      const { code, inviteId } = await createLink(call, { maxUses: 1 });
      clerk.createMembership.mockRejectedValueOnce(new Error("Clerk upstream responded 503"));
      actor = newcomer;
      await accept(call, code);
      await db.updateTable("organization_invite_redemptions").set({ attempts: 5 }).execute();
      clock = new Date(clock.getTime() + 61_000);
      await composition.join!.retryAwaitingUpstream();
      actor = admin;
      await call("DELETE", `/api/organizations/${org}/invites/${inviteId}`);
      actor = newcomer;
      expect(await accept(call, code)).toEqual({ status: "failed" });
      expect(clerk.createMembership).toHaveBeenCalledTimes(1);
    });

    describe("round 2", () => {
        /** Clerk's webhook for a membership it just made, projected the way the webhook route projects it. */
      const leaveClerk = async (actorId: string) => { upstreamMembers = upstreamMembers.filter((id) => id !== actorId); await projection.reconcile(org); };

      it("P1-3: a used-up link that a denial can reopen still counts toward the 500 pending invites", async () => {
        const run = await app();
        const { code, inviteId } = await createLink(run.call, { requireApproval: true, maxUses: 1 });
        actor = newcomer;
        expect((await accept(run.call, code)).status).toBe("awaiting_approval");
        await db.insertInto("organization_invites").values(Array.from({ length: 499 }, (_, index) => ({
          invite_id: randomUUID(), organization_id: org, kind: "link" as const, email_lower: null,
          code_hash: Buffer.from(index.toString(16).padStart(64, "0"), "hex"), code_preview: "AAAA", role: "org:member" as const,
          max_uses: 1, state: "pending" as const, created_by: admin, expires_at: new Date(clock.getTime() + 86_400_000),
        }))).execute();
        actor = admin;
        expect((await run.call("POST", `/api/organizations/${org}/invite-links`, {})).status).toBe(409);
        expect((await run.call("POST", `/api/organizations/${org}/invites/${inviteId}/decide`, { decision: "deny", actorId: newcomer, revision: 1 })).status).toBe(200);
        const pending = await db.selectFrom("organization_invites").select((eb) => eb.fn.countAll<string>().as("count")).where("state", "=", "pending").executeTakeFirstOrThrow();
        expect(Number(pending.count)).toBe(500);
      });

      it("P1-5: accept answers joined only while the membership is there, and reports a join that ended", async () => {
        const run = await app();
        const used = await createLink(run.call, { maxUses: 3 });
        actor = newcomer;
        expect((await accept(run.call, used.code)).status).toBe("joined");
        await leaveClerk(newcomer);
        expect(await accept(run.call, used.code)).toEqual({ status: "invalid" });

      });
    });

    describe("round 3", () => {
      const WEEK_MS = 7 * 86_400_000;
      const newGroup = async (call: Call, name: string) => OrganizationGroupSchema.parse(await (await call("POST", `/api/organizations/${org}/groups`, { name })).json());
      const membershipEvent = (type: "organizationMembership.created" | "organizationMembership.deleted", actorId: string, hook?: Awaited<ReturnType<typeof app>>["composition"]["membershipHook"]) =>
        applyClerkOrganizationEvent(repository, {
          eventId: randomUUID(), type, occurredAt: clock,
          organization: { organizationId: org, name: "Northwind", slug: "northwind", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
          membership: { membershipId: membershipId(actorId), actorId, role: "org:member", sourceUpdatedAt: clock },
        }, hook ? { hook } : {});

      it("P1-1: a member Clerk has already removed is not told joined while the projection still shows them", async () => {
        const run = await app();
        const used = await createLink(run.call, { maxUses: 3 });
        actor = newcomer;
        expect((await accept(run.call, used.code)).status).toBe("joined");
        expect((await repository.getMembership({ organizationId: org, actorId: newcomer }))?.state).toBe("active");
        // Clerk removes them; neither the webhook nor a reconcile has arrived yet.
        upstreamMembers = upstreamMembers.filter((id) => id !== newcomer);
        expect(await accept(run.call, used.code)).toEqual({ status: "invalid" });
        // When Clerk cannot be asked, the answer is "not yet", never "joined".
        clerk.getMembership.mockRejectedValueOnce(new Error("Clerk upstream responded 503"));
        expect(await accept(run.call, used.code)).toEqual({ status: "pending", organizationName: "Northwind" });
      });

      it("keeps a member admitted independently out of an earlier link's teams", async () => {
        const run = await app();
        const group = await newGroup(run.call, "Finance");
        const link = await createLink(run.call, { groupIds: [group.groupId] });
        clerk.createMembership.mockRejectedValueOnce(new Error("delivery unknown"));
        actor = newcomer;
        expect((await accept(run.call, link.code)).status).toBe("pending");
        clock = new Date(clock.getTime() + 61_000);
        upstreamMembers.push(newcomer);
        clerkCreatedAt.set(newcomer, clock);
        await run.composition.join!.retryAwaitingUpstream();
        expect(await projection.isCurrentMember({ organizationId: org, actorId: newcomer })).toBe(true);
        expect(await teamMembers()).toEqual([]);
      });

      it("P1-1: a join waiting on Clerk is never finished on a membership that only the stale projection still has", async () => {
        const run = await app();
        const group = await newGroup(run.call, "Finance");
        const link = await createLink(run.call, { maxUses: 3, groupIds: [group.groupId] });
        clerk.createMembership.mockRejectedValueOnce(new Error("Clerk upstream responded 503"));
        actor = newcomer;
        expect((await accept(run.call, link.code)).status).toBe("pending");
        // Admitted another way and projected, then removed at Clerk before any webhook or reconcile.
        upstreamMembers.push(newcomer);
        await projection.reconcile(org);
        upstreamMembers = upstreamMembers.filter((id) => id !== newcomer);
        expect(await accept(run.call, link.code)).toEqual({ status: "pending", organizationName: "Northwind" });
        expect(await teamMembers()).toEqual([]);
        // After the first claim's lease the join asks Clerk again and stands on the membership Clerk made for it.
        clock = new Date(clock.getTime() + 61_000);
        expect((await accept(run.call, link.code)).status).toBe("joined");
        expect(await db.selectFrom("organization_invite_redemptions").select(["state", "membership_id"]).executeTakeFirstOrThrow()).toEqual({ state: "joined", membership_id: "orgmem_made1" });
        expect(upstreamMembers).toContain(newcomer);
        expect(await teamMembers()).toEqual([{ actor_id: newcomer }]);
      });

      it("P1-3: a link approval request ends after 7 days: no decision applies, the sweeper returns its seat, and the person may ask again", async () => {
        const run = await app();
        const { code, inviteId } = await createLink(run.call, { requireApproval: true, maxUses: 1, expiresInDays: 30 });
        actor = newcomer;
        expect((await accept(run.call, code)).status).toBe("awaiting_approval");
        const decide = (decision: string, revision: number) => run.call("POST", `/api/organizations/${org}/invites/${inviteId}/decide`, { decision, actorId: newcomer, revision });
        const requests = async () => JoinRequestPageSchema.parse(await (await run.call("GET", `/api/organizations/${org}/join-requests`)).json()).requests;
        const queue = async () => (await requests()).map((request) => request.actorId);
        actor = admin;
        clock = new Date(clock.getTime() + WEEK_MS - 60_000);
        expect(await run.composition.join!.expireApprovals()).toBe(0);
        expect(await queue()).toEqual([newcomer]);
        clock = new Date(clock.getTime() + 61_000);
        // Past the deadline and not swept yet: out of the queue, and neither decision applies.
        expect(await queue()).toEqual([]);
        expect((await decide("approve", 1)).status).toBe(409);
        expect((await decide("deny", 1)).status).toBe(409);
        expect(clerk.createMembership).not.toHaveBeenCalled();
        expect(await run.composition.join!.expireApprovals()).toBe(1);
        expect(await run.composition.join!.expireApprovals()).toBe(0);
        expect(await redemptions()).toEqual([{ actor_id: newcomer, state: "failed" }]);
        expect(await db.selectFrom("organization_invites").select(["use_count", "state"]).where("invite_id", "=", inviteId).executeTakeFirstOrThrow()).toEqual({ use_count: 0, state: "pending" });
        expect(await db.selectFrom("organization_audit").select(["action", "actor_kind", "subject_ref", "detail"]).where("action", "like", "team.join.%").execute())
          .toEqual([{ action: "team.join.expired", actor_kind: "system", subject_ref: inviteId, detail: { applicant: newcomer } }]);
        // The same person may ask again; the new request has its own 7 days.
        actor = newcomer;
        expect((await accept(run.call, code)).status).toBe("awaiting_approval");
        actor = admin;
        expect((await requests()).map((request) => [request.actorId, request.requestedAt])).toEqual([[newcomer, clock.toISOString()]]);
        expect((await decide("approve", 3)).status).toBe(200);
        expect(await redemptions()).toEqual([{ actor_id: newcomer, state: "joined" }]);
      });

      it("P1-5: a person who leaves and joins again has the new invite's teams only", async () => {
        const run = await app();
        const [finance, ops] = [await newGroup(run.call, "Finance"), await newGroup(run.call, "Ops")];
        const first = await createLink(run.call, { maxUses: 3, groupIds: [finance.groupId] });
        const second = await createLink(run.call, { maxUses: 3, groupIds: [ops.groupId] });
        actor = newcomer;
        expect((await accept(run.call, first.code)).status).toBe("joined");
        expect(await db.selectFrom("organization_group_members").select("group_id").where("actor_id", "=", newcomer).execute()).toEqual([{ group_id: finance.groupId }]);
        // Clerk no longer lists them: the reconcile that ends the membership also ends their team places.
        upstreamMembers = upstreamMembers.filter((id) => id !== newcomer);
        await projection.reconcile(org);
        expect(await teamMembers()).toEqual([]);
        expect((await accept(run.call, second.code)).status).toBe("joined");
        clock = new Date(clock.getTime() + 1_000);
        await membershipEvent("organizationMembership.created", newcomer, run.composition.membershipHook);
        actor = admin;
        const groups = OrganizationGroupListSchema.parse(await (await run.call("GET", `/api/organizations/${org}/groups`)).json()).groups;
        expect(groups.map((group) => [group.name, group.memberActorIds])).toEqual([["Finance", []], ["Ops", [newcomer]]]);
      });

      it("P1-5: Clerk's membership-deleted webhook ends the person's team places with the membership, in this organization only", async () => {
        const run = await app();
        const finance = await newGroup(run.call, "Finance");
        expect((await run.call("PUT", `/api/organizations/${org}/groups/${finance.groupId}/members/${member}`)).status).toBeLessThan(300);
        // A team of another organization the same person belongs to is not touched.
        const elsewhere = randomUUID();
        await db.insertInto("organization_groups").values({ group_id: elsewhere, organization_id: "org_2other0000000000000000001", name: "Design", created_by: admin, created_at: clock }).execute();
        await db.insertInto("organization_group_members").values({ group_id: elsewhere, actor_id: member, added_by: admin, added_at: clock }).execute();
        clock = new Date(clock.getTime() + 1_000);
        await membershipEvent("organizationMembership.deleted", member);
        expect(await db.selectFrom("organization_group_members").select("group_id").where("actor_id", "=", member).execute()).toEqual([{ group_id: elsewhere }]);
      });
    });
  });
});
