import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AcceptInviteResultSchema,
  CreateEmailInvitesResultSchema,
  CreateInviteLinkResultSchema,
  InviteLandingSchema,
  OrganizationGroupListSchema,
  OrganizationGroupSchema,
} from "../../../packages/contracts/src/team-org.js";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { createOrganizationMembershipProjection } from "../../../packages/platform/src/organizations/projection.js";
import { PlatformOrganizationRepository } from "../../../packages/platform/src/organizations/repository.js";
import { bootstrapTeamOrgDatabase, type TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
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
  let clock: Date;
  let actor: string | null;
  let env: NodeJS.ProcessEnv;
  let upstreamMembers: string[];
  let clerk: JoinUpstream & { createMembership: ReturnType<typeof vi.fn>; listVerifiedEmails: ReturnType<typeof vi.fn> };
  let sentLinks: string[];

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<TeamOrgDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    await bootstrapTeamOrgDatabase(db);
    clock = new Date("2026-12-08T03:00:00.000Z");
    upstreamMembers = [admin, member];
    const repository = new PlatformOrganizationRepository(db, { now: () => clock });
    projection = createOrganizationMembershipProjection({
      repository, now: () => clock,
      upstream: {
        listOrganizationsForActor: async (actorId) => (upstreamMembers.includes(actorId) ? [org] : []),
        listMembers: async () => ({
          organization: { organizationId: org, name: "Northwind", slug: "northwind", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
          members: upstreamMembers.map((actorId) => ({ membershipId: `orgmem_${actorId}`, actorId, role: actorId === admin ? "org:admin" : "org:member", sourceUpdatedAt: new Date(1_000) })),
        }),
      },
    });
    await projection.reconcile(org);
    actor = admin;
    env = { MATRIX_FLAGS: "all", MATRIX_APP_ORIGIN: "https://app.matrix-os.com" };
    sentLinks = [];
    clerk = {
      createMembership: vi.fn(async (_org: string, actorId: string) => { if (!upstreamMembers.includes(actorId)) upstreamMembers.push(actorId); }),
      listVerifiedEmails: vi.fn(async () => ["ava@northwind.test"]),
      revokeInvitation: vi.fn(async () => undefined),
    };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await projection.shutdown();
    await destroyTestPlatformDb(fixture.db);
  });

  async function app() {
    const composition = await createTeamOrg({
      env, db, organizations: { repository: new PlatformOrganizationRepository(db, { now: () => clock }), projection },
      resolveActor: async () => actor, now: () => clock,
      resolveMemberProfiles: async (ids) => new Map(ids.map((id) => [id, { displayName: id === admin ? "Rosa" : "Someone" }])),
      inviteUpstream: { createInvitation: async ({ redirectUrl }) => { sentLinks.push(redirectUrl); return { invitationId: `orginv_${sentLinks.length}` }; }, revokeInvitation: async () => undefined },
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
    expect((await call("POST", `/api/organizations/${org}/invites/${inviteId}/decide`, { decision: "approve", actorId: newcomer })).status).toBe(403);
    actor = admin;
    expect((await call("POST", `/api/organizations/${org}/invites/${inviteId}/decide`, { decision: "approve", actorId: newcomer })).status).toBe(200);
    expect((await call("POST", `/api/organizations/${org}/invites/${inviteId}/decide`, { decision: "deny", actorId: newcomer })).status).toBe(409);
    expect(clerk.createMembership).toHaveBeenCalledTimes(1);
    expect((await call("POST", `/api/organizations/${org}/invites/${inviteId}/decide`, { decision: "maybe", actorId: newcomer })).status).toBe(422);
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
});
