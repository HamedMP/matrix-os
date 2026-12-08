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
import type { JoinUpstream } from "../../../packages/platform/src/team/join.js";
import { sweepUnresolvedRevokes } from "../../../packages/platform/src/team/membership-hook.js";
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
  let sentLinks: string[];

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<TeamOrgDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    await bootstrapTeamOrgDatabase(db);
    clock = new Date("2026-12-08T03:00:00.000Z");
    upstreamMembers = [admin, member];
    clerkIds = new Map();
    // One repository for the projection and the Team composition, as in production.
    repository = new PlatformOrganizationRepository(db, { now: () => clock });
    projection = createOrganizationMembershipProjection({
      repository, now: () => clock,
      upstream: {
        listOrganizationsForActor: async (actorId) => (upstreamMembers.includes(actorId) ? [org] : []),
        listMembers: async () => ({
          organization: { organizationId: org, name: "Northwind", slug: "northwind", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
          members: upstreamMembers.map((actorId) => ({ membershipId: membershipId(actorId), actorId, role: actorId === admin ? "org:admin" : "org:member", sourceUpdatedAt: new Date(1_000) })),
        }),
      },
    });
    await projection.reconcile(org);
    actor = admin;
    env = { MATRIX_FLAGS: "all", MATRIX_APP_ORIGIN: "https://app.matrix-os.com" };
    sentLinks = [];
    clerkCreatedAt = new Map();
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
      inviteUpstream: { createInvitation: async ({ redirectUrl }) => { sentLinks.push(redirectUrl); return { invitationId: `orginv_${sentLinks.length}` }; }, revokeInvitation: (...args: unknown[]) => revokeAtClerk(...args) as Promise<void> },
      joinUpstream: clerk,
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

  it("an email invite needs the matching verified email", async () => {
    const { call } = await app();
    await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["leo@northwind.test"], role: "org:admin" });
    const code = sentLinks.at(-1)!.split("/").pop()!;
    actor = newcomer;
    expect(await (await call("POST", "/api/join/accept", { code })).json()).toEqual({ status: "email_mismatch" });
    clerk.listVerifiedEmails.mockResolvedValueOnce(["leo@northwind.test"]);
    expect((await (await call("POST", "/api/join/accept", { code })).json()).status).toBe("joined");
    expect(clerk.createMembership).toHaveBeenCalledWith(org, newcomer, "org:admin");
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

    it("a failed join keeps its used-up invite closed while a replacement for that email is pending", async () => {
      const { call, composition } = await app();
      await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:member" });
      const code = sentLinks.at(-1)!.split("/").pop()!;
      clerk.createMembership.mockRejectedValue(new Error("Clerk upstream responded 503"));
      actor = newcomer;
      expect((await (await call("POST", "/api/join/accept", { code })).json()).status).toBe("pending");
      actor = admin;
      expect((await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:member" })).status).toBe(201);
      await db.updateTable("organization_invite_redemptions").set({ attempts: 5 }).execute();
      clock = new Date(clock.getTime() + 61_000);
      expect(await composition.join!.retryAwaitingUpstream()).toEqual({ retried: 0, failed: 1 });
      const states = await db.selectFrom("organization_invites").select("state").execute();
      expect(states.map((row) => row.state).sort()).toEqual(["exhausted", "pending"]);
    });
  });

  describe("cross-review fixes (#4128)", () => {
    type Call = Awaited<ReturnType<typeof app>>["call"];
    const applicant = (index: number) => `user_applicant${String(index).padStart(14, "0")}`;
    const accept = async (call: Call, code: string) => (await call("POST", "/api/join/accept", { code })).json() as Promise<{ status: string }>;
    const redemptions = () => db.selectFrom("organization_invite_redemptions").select(["actor_id", "state"]).execute();
    const teamMembers = () => db.selectFrom("organization_group_members").select("actor_id").execute();
    const cleanups = () => db.selectFrom("organization_clerk_cleanups").select(["kind", "target_id", "state", "attempts"]).execute();
    const membershipReview = async () => {
      expect(clerk.removeMembership).not.toHaveBeenCalled();
      expect((await cleanups()).filter(({ kind }) => kind === "remove_membership")).toEqual([
        expect.objectContaining({ kind: "remove_membership", target_id: newcomer, state: "failed" }),
      ]);
    };

    /** Starts an accept, revokes the invite while the Clerk call is still open, then lets Clerk answer. */
    async function acceptWhileRevoked(call: Call, link: { code: string; inviteId: string }, created: boolean) {
      let release!: () => void;
      const calls = clerk.createMembership.mock.calls.length;
      clerk.createMembership.mockImplementationOnce(async (_org: string, actorId: string) => {
        await new Promise<void>((resolve) => { release = resolve; });
        if (created) { upstreamMembers.push(actorId); clerkIds.set(actorId, `orgmem_made${clerkIds.size + 1}`); }
        return { created, membershipId: membershipId(actorId) };
      });
      actor = newcomer;
      const accepting = call("POST", "/api/join/accept", { code: link.code });
      await vi.waitFor(() => expect(clerk.createMembership.mock.calls.length).toBe(calls + 1));
      actor = admin;
      expect((await call("DELETE", `/api/organizations/${org}/invites/${link.inviteId}`)).status).toBe(200);
      release();
      return (await accepting).json();
    }

    it("P0-2: a revoke that lands while Clerk is answering ends the join, applies no team and quarantines the membership it created", async () => {
      const { call } = await app();
      const group = OrganizationGroupSchema.parse(await (await call("POST", `/api/organizations/${org}/groups`, { name: "Finance" })).json());
      const link = await createLink(call, { maxUses: 3, groupIds: [group.groupId] });
      expect(await acceptWhileRevoked(call, link, true)).toEqual({ status: "invalid" });
      expect(await redemptions()).toEqual([{ actor_id: newcomer, state: "failed" }]);
      expect(await teamMembers()).toEqual([]);
      await membershipReview();
    });

    it("P0-2: a membership that existed before the join is never removed", async () => {
      const { call } = await app();
      const link = await createLink(call, { maxUses: 3 });
      expect(await acceptWhileRevoked(call, link, false)).toEqual({ status: "invalid" });
      expect(clerk.removeMembership).not.toHaveBeenCalled();
      expect(await redemptions()).toEqual([{ actor_id: newcomer, state: "failed" }]);
      expect(await cleanups()).toEqual([]);
    });

    it("P0-2: a failed lookup blocks a new join until the sweeper confirms absence", async () => {
      const { call, composition } = await app();
      const revoked = await createLink(call, { maxUses: 3 });
      const other = await createLink(call, { maxUses: 3 });
      clerk.getMembership.mockRejectedValueOnce(new Error("Clerk upstream responded 503"));
      expect(await acceptWhileRevoked(call, revoked, true)).toEqual({ status: "invalid" });
      expect(await cleanups()).toEqual([{ kind: "remove_membership", target_id: newcomer, state: "pending", attempts: 1 }]);
      actor = newcomer;
      expect(await accept(call, other.code)).toEqual({ status: "pending", organizationName: "Northwind" });
      expect(clerk.createMembership).toHaveBeenCalledTimes(1);
      clock = new Date(clock.getTime() + 31_000);
      upstreamMembers = upstreamMembers.filter((id) => id !== newcomer);
      expect(await composition.cleanups!.run()).toEqual({ done: 1, failed: 0 });
      expect(clerk.removeMembership).not.toHaveBeenCalled();
      expect(await cleanups()).toEqual([]);
      expect((await accept(call, other.code)).status).toBe("joined");
    });

    /** Clerk makes the membership, but its answer never arrives (a timeout on our side). */
    const answerLost = () => clerk.createMembership.mockImplementationOnce(async (_org: string, actorId: string) => {
      upstreamMembers.push(actorId);
      clerkCreatedAt.set(actorId, clock);
      throw new Error("The operation timed out");
    });

    /** The admin revokes, and after the claim's lease the sweeper ends the join. */
    async function revokeThenSweep(run: Awaited<ReturnType<typeof app>>, inviteId: string) {
      actor = admin;
      expect((await run.call("DELETE", `/api/organizations/${org}/invites/${inviteId}`)).status).toBe(200);
      clock = new Date(clock.getTime() + 61_000);
      expect(await run.composition.join!.retryAwaitingUpstream()).toEqual({ retried: 0, failed: 1 });
    }

    it("P0-3: creation time alone sends a lost Clerk answer to review without deleting the membership", async () => {
      const run = await app();
      const link = await createLink(run.call, { maxUses: 3 });
      answerLost();
      actor = newcomer;
      expect((await accept(run.call, link.code)).status).toBe("pending");
      await revokeThenSweep(run, link.inviteId);
      expect(upstreamMembers).toContain(newcomer);
      expect(await redemptions()).toEqual([{ actor_id: newcomer, state: "failed" }]);
      await membershipReview();
      expect(await db.selectFrom("organization_clerk_cleanups").select("membership_id").executeTakeFirstOrThrow()).toEqual({ membership_id: null });
    });

    it("P0-2: a lost Clerk answer, then a revoke: a membership older than the first claim is left alone", async () => {
      const run = await app();
      const link = await createLink(run.call, { maxUses: 3 });
      // Clerk already had this membership; the projection had not caught up, so the join was allowed to start.
      upstreamMembers.push(newcomer);
      clerkCreatedAt.set(newcomer, new Date(clock.getTime() - 1));
      clerk.createMembership.mockRejectedValueOnce(new Error("The operation timed out"));
      actor = newcomer;
      expect((await accept(run.call, link.code)).status).toBe("pending");
      await revokeThenSweep(run, link.inviteId);
      expect(clerk.removeMembership).not.toHaveBeenCalled();
      expect(upstreamMembers).toContain(newcomer);
      await membershipReview();
    });

    it("P0-2: a person the projection showed as a member at the first claim is never looked up or removed", async () => {
      const run = await app();
      const { code, inviteId } = await createLink(run.call, { requireApproval: true });
      actor = newcomer;
      expect((await accept(run.call, code)).status).toBe("awaiting_approval");
      // They join another way while waiting; Clerk even dates that membership after the claim below.
      upstreamMembers.push(newcomer);
      clerkCreatedAt.set(newcomer, new Date(clock.getTime() + 3_600_000));
      await projection.reconcile(org);
      clerk.createMembership.mockRejectedValueOnce(new Error("The operation timed out"));
      actor = admin;
      expect((await run.call("POST", `/api/organizations/${org}/invites/${inviteId}/decide`, { decision: "approve", actorId: newcomer, revision: 1 })).status).toBe(200);
      expect(await db.selectFrom("organization_invite_redemptions").select("member_at_first_claim").executeTakeFirstOrThrow()).toEqual({ member_at_first_claim: true });
      await revokeThenSweep(run, inviteId);
      expect(clerk.getMembership).not.toHaveBeenCalled();
      expect(clerk.removeMembership).not.toHaveBeenCalled();
      expect(await cleanups()).toEqual([]);
    });

    it("P0-2: the first claim's time and facts are kept by later claims", async () => {
      const run = await app();
      const link = await createLink(run.call, { maxUses: 3 });
      const firstClaim = clock;
      clerk.createMembership.mockRejectedValue(new Error("Clerk upstream responded 503"));
      actor = newcomer;
      expect((await accept(run.call, link.code)).status).toBe("pending");
      clock = new Date(clock.getTime() + 61_000);
      expect((await accept(run.call, link.code)).status).toBe("pending");
      const row = await db.selectFrom("organization_invite_redemptions").select(["attempts", "first_claimed_at", "member_at_first_claim"]).executeTakeFirstOrThrow();
      expect(row).toEqual({ attempts: 2, first_claimed_at: firstClaim, member_at_first_claim: false });
    });

    it("P0-2: a revoke during a later attempt still quarantines the membership an earlier lost answer made", async () => {
      const run = await app();
      const link = await createLink(run.call, { maxUses: 3 });
      answerLost();
      actor = newcomer;
      expect((await accept(run.call, link.code)).status).toBe("pending");
      clock = new Date(clock.getTime() + 61_000);
      // This attempt is told "already a member", so it cannot know the join itself made the membership.
      expect(await acceptWhileRevoked(run.call, link, false)).toEqual({ status: "invalid" });
      expect(await redemptions()).toEqual([{ actor_id: newcomer, state: "failed" }]);
      await membershipReview();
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

    async function emailInviteWithTeam(call: Call) {
      const group = OrganizationGroupSchema.parse(await (await call("POST", `/api/organizations/${org}/groups`, { name: "Finance" })).json());
      await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:member", groupIds: [group.groupId] });
      // Clerk's own accept created the membership and its webhook was projected before Matrix heard of the join.
      upstreamMembers.push(newcomer);
      await projection.reconcile(org);
      return sentLinks.at(-1)!.split("/").pop()!;
    }

    it("P1-1: an email invite whose Clerk membership was projected first still ends joined with its team, once", async () => {
      const { call } = await app();
      const code = await emailInviteWithTeam(call);
      actor = newcomer;
      expect((await accept(call, code)).status).toBe("joined");
      expect((await accept(call, code)).status).toBe("joined");
      expect(clerk.createMembership).not.toHaveBeenCalled();
      expect(await redemptions()).toEqual([{ actor_id: newcomer, state: "joined" }]);
      expect(await db.selectFrom("organization_invites").select(["state", "use_count"]).executeTakeFirstOrThrow()).toEqual({ state: "exhausted", use_count: 1 });
      expect(await teamMembers()).toEqual([{ actor_id: newcomer }]);
      actor = admin;
      const list = OrganizationInviteListSchema.parse(await (await call("GET", `/api/organizations/${org}/invites`)).json());
      expect(list.invites.map((invite) => invite.status)).toEqual(["joined"]);
    });

    it("P1-1: the sweeper settles a webhook-first email invite when the join page is never opened", async () => {
      const { call, composition } = await app();
      await emailInviteWithTeam(call);
      await db.updateTable("organization_memberships").set({ email: "Ava@Northwind.test" }).where("actor_id", "=", newcomer).execute();
      expect(await composition.join!.settleProjectedEmailInvites()).toBe(1);
      expect(await composition.join!.settleProjectedEmailInvites()).toBe(0);
      expect(await redemptions()).toEqual([{ actor_id: newcomer, state: "joined" }]);
      expect(await teamMembers()).toEqual([{ actor_id: newcomer }]);
    });

    it("P1-3: turning invite links off stops link landing, accept, retries and the queue; email invites keep working", async () => {
      const { call } = await app();
      const link = await createLink(call, { maxUses: 3 });
      await call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:member" });
      const emailCode = sentLinks.at(-1)!.split("/").pop()!;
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
      expect((await accept(off.call, emailCode)).status).toBe("joined");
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
      type Run = Awaited<ReturnType<typeof app>>;
      /** Clerk's webhook for a membership it just made, projected the way the webhook route projects it. */
      const clerkJoined = (run: Run, actorId: string, eventId: string) => applyClerkOrganizationEvent(new PlatformOrganizationRepository(db, { now: () => clock }), {
        eventId, type: "organizationMembership.created", occurredAt: clock,
        organization: { organizationId: org, name: "Northwind", slug: "northwind", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
        membership: { membershipId: membershipId(actorId), actorId, role: "org:member", sourceUpdatedAt: clock },
      }, { hook: run.composition.membershipHook! });
      const leaveClerk = async (actorId: string) => { upstreamMembers = upstreamMembers.filter((id) => id !== actorId); await projection.reconcile(org); };

      it("P0-2: an email invite revoked in Matrix but accepted at Clerk quarantines the membership", async () => {
        const run = await app();
        await run.call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["leo@northwind.test"], role: "org:member" });
        const invite = await db.selectFrom("organization_invites").select("invite_id").executeTakeFirstOrThrow();
        // Clerk: the invitation is no longer pending. That can mean it was accepted.
        revokeAtClerk.mockRejectedValue(Object.assign(new Error("Clerk upstream responded 400"), { status: 400 }));
        expect((await run.call("DELETE", `/api/organizations/${org}/invites/${invite.invite_id}`)).status).toBe(200);
        expect(await cleanups()).toEqual([{ kind: "revoke_invitation", target_id: "orginv_1", state: "failed", attempts: 1 }]);
        // It was: Clerk made a membership for the person who holds that address.
        upstreamMembers.push(newcomer);
        clerkIds.set(newcomer, "orgmem_fromInvitation");
        clerk.listVerifiedEmails.mockResolvedValue(["leo@northwind.test"]);
        await clerkJoined(run, newcomer, "evt_accept");
        await membershipReview();
        expect(await projection.isCurrentMember({ organizationId: org, actorId: newcomer })).toBe(false);
        expect(await redemptions()).toEqual([]);
      });

      it("P0-2: reconciliation quarantines the membership from an unresolved revoke before it grants access", async () => {
        const run = await app();
        await run.call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["leo@northwind.test"], role: "org:member" });
        const invite = await db.selectFrom("organization_invites").select("invite_id").executeTakeFirstOrThrow();
        revokeAtClerk.mockRejectedValue(Object.assign(new Error("Clerk upstream responded 400"), { status: 400 }));
        await run.call("DELETE", `/api/organizations/${org}/invites/${invite.invite_id}`);
        clerk.listVerifiedEmails.mockImplementation(async (actorId: string) => (actorId === newcomer ? ["leo@northwind.test"] : []));
        const sweep = (verified?: boolean) => sweepUnresolvedRevokes({
          db, upstream: clerk, cleanups: run.composition.cleanups!, now: () => clock,
          reconcile: async (id) => (verified === false ? { verified } : projection.reconcile(id)),
        });
        // Nobody holds the address yet and Clerk's member list could not be read: still unresolved.
        expect(await sweep(false)).toBe(0);
        expect(await cleanups()).toEqual([{ kind: "revoke_invitation", target_id: "orginv_1", state: "failed", attempts: 2 }]);
        // The invitation was accepted at Clerk; only reconciliation shows the member.
        clock = new Date(clock.getTime() + 1_000);
        upstreamMembers.push(newcomer);
        clerkIds.set(newcomer, "orgmem_fromInvitation");
        expect(await sweep()).toBe(1);
        await membershipReview();
        expect(upstreamMembers).toEqual([admin, member, newcomer]);
        expect(await projection.isCurrentMember({ organizationId: org, actorId: newcomer })).toBe(false);
      });

      it("P0-2: a former member's old joined record does not protect the membership a revoked rejoin made", async () => {
        const run = await app();
        const [first, second] = [await createLink(run.call, { maxUses: 3 }), await createLink(run.call, { maxUses: 3 })];
        actor = newcomer;
        expect((await accept(run.call, first.code)).status).toBe("joined");
        await leaveClerk(newcomer);
        expect(await acceptWhileRevoked(run.call, second, true)).toEqual({ status: "invalid" });
        await membershipReview();
        expect(upstreamMembers).toContain(newcomer);
      });

      it("P0-3: a removal that is still queued never deletes the membership that replaced the one it was queued for", async () => {
        const run = await app();
        const link = await createLink(run.call, { maxUses: 3 });
        clerk.getMembership.mockRejectedValueOnce(new Error("Clerk upstream responded 503"));
        expect(await acceptWhileRevoked(run.call, link, true)).toEqual({ status: "invalid" });
        expect(await cleanups()).toHaveLength(1);
        // That membership is removed and the person is admitted again another way: Clerk gives a new id.
        clerkIds.set(newcomer, "orgmem_replacement");
        clock = new Date(clock.getTime() + 31_000);
        expect(await run.composition.cleanups!.run()).toEqual({ done: 0, failed: 1 });
        await membershipReview();
        expect(upstreamMembers).toContain(newcomer);
      });

      it("P1-1: Clerk's membership webhook uses up the matching email invite and applies its team in the same transaction, once", async () => {
        const run = await app();
        const group = OrganizationGroupSchema.parse(await (await run.call("POST", `/api/organizations/${org}/groups`, { name: "Finance" })).json());
        await run.call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["leo@northwind.test"], role: "org:member", groupIds: [group.groupId] });
        // The invite went to one of the person's verified addresses, not the one Clerk shows for them.
        upstreamMembers.push(newcomer);
        clerk.listVerifiedEmails.mockResolvedValue(["ava@northwind.test", "leo@northwind.test"]);
        await clerkJoined(run, newcomer, "evt_join");
        await clerkJoined(run, newcomer, "evt_join");
        expect(await db.selectFrom("organization_invite_redemptions").select(["actor_id", "state", "membership_id"]).execute())
          .toEqual([{ actor_id: newcomer, state: "joined", membership_id: `orgmem_${newcomer}` }]);
        expect(await db.selectFrom("organization_invites").select(["state", "use_count"]).executeTakeFirstOrThrow()).toEqual({ state: "exhausted", use_count: 1 });
        expect(await teamMembers()).toEqual([{ actor_id: newcomer }]);
        expect(clerk.createMembership).not.toHaveBeenCalled();
      });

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

      it("P1-4: link joins that wait while links are off do not hold back the retry of an email join", async () => {
        const run = await app();
        const link = await createLink(run.call, { maxUses: 3 });
        await run.call("POST", `/api/organizations/${org}/invites`, { emailAddresses: ["ava@northwind.test"], role: "org:member" });
        const emailCode = sentLinks.at(-1)!.split("/").pop()!;
        clerk.createMembership.mockRejectedValue(new Error("Clerk upstream responded 503"));
        for (const who of [applicant(1), applicant(2), newcomer]) {
          actor = who;
          clock = new Date(clock.getTime() + 1_000);
          expect((await accept(run.call, who === newcomer ? emailCode : link.code)).status).toBe("pending");
        }
        env = { ...env, MATRIX_FLAGS: "all,-team_invite_links" };
        const off = await app();
        clock = new Date(clock.getTime() + 61_000);
        clerk.createMembership.mockClear();
        expect(await off.composition.join!.retryAwaitingUpstream(2)).toEqual({ retried: 1, failed: 0 });
        expect(clerk.createMembership).toHaveBeenCalledWith(org, newcomer, "org:member");
      });

      it("P1-5: accept answers joined only while the membership is there, and reports a join that ended", async () => {
        const run = await app();
        const used = await createLink(run.call, { maxUses: 3 });
        actor = newcomer;
        expect((await accept(run.call, used.code)).status).toBe("joined");
        await leaveClerk(newcomer);
        expect(await accept(run.call, used.code)).toEqual({ status: "invalid" });
        // A projected member whose waiting join is on a revoked invite is told so, not "joined".
        const revoked = await createLink(run.call, { maxUses: 3 });
        answerLost();
        actor = applicant(1);
        expect((await accept(run.call, revoked.code)).status).toBe("pending");
        await projection.reconcile(org);
        actor = admin;
        await run.call("DELETE", `/api/organizations/${org}/invites/${revoked.inviteId}`);
        actor = applicant(1);
        expect(await accept(run.call, revoked.code)).toEqual({ status: "invalid" });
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

      it("P1-1: the sweeper does not settle an email invite for a projected member Clerk no longer has", async () => {
        const run = await app();
        await emailInviteWithTeam(run.call);
        await db.updateTable("organization_memberships").set({ email: "ava@northwind.test" }).where("actor_id", "=", newcomer).execute();
        upstreamMembers = upstreamMembers.filter((id) => id !== newcomer);
        expect(await run.composition.join!.settleProjectedEmailInvites()).toBe(0);
        expect(await redemptions()).toEqual([]);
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
