import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CollaborationDirectoryEventSchema } from "../../../packages/contracts/src/collaboration.js";
import { AccessRequestListSchema, AccessRequestSchema, AppViewerSchema } from "../../../packages/contracts/src/team-org.js";
import { bootstrapPlatformCollaborationDatabase } from "../../../packages/platform/src/collaboration/database.js";
import { PlatformCollaborationRepository } from "../../../packages/platform/src/collaboration/repository.js";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { createOrganizationMembershipProjection } from "../../../packages/platform/src/organizations/projection.js";
import { PlatformOrganizationRepository } from "../../../packages/platform/src/organizations/repository.js";
import { ACTIVATION_MAX_ATTEMPTS, TeamAppAccess, type OrgAudienceActivation } from "../../../packages/platform/src/team/app-access.js";
import { bootstrapTeamOrgDatabase, type TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { createTeamOrg } from "../../../packages/platform/src/team/wiring.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

const org = "org_2apps00000000000000000001";
const owner = "user_owner0000000000000000";
const admin = "user_admin00000000000000000";
const member = "user_member0000000000000000";
const outsider = "user_outsider00000000000000";

describe("viewer card and access requests (spec 2789 B2)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<TeamOrgDatabase>;
  let projection: ReturnType<typeof createOrganizationMembershipProjection>;
  let clock: Date;
  let actor: string;
  let scopeId: string;
  let clerkDown = false;
  /** Who Clerk lists as members of the organization. */
  let orgMembers: string[];

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<TeamOrgDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    await bootstrapPlatformCollaborationDatabase(db as never);
    clock = new Date("2026-12-08T04:00:00.000Z");
    const repository = new PlatformOrganizationRepository(db, { now: () => clock });
    projection = createOrganizationMembershipProjection({
      repository, now: () => clock,
      upstream: {
        listOrganizationsForActor: async (actorId) => (orgMembers.includes(actorId) ? [org] : []),
        listMembers: async () => {
          if (clerkDown) throw new Error("Clerk upstream responded 503");
          return {
            organization: { organizationId: org, name: "Northwind", slug: "northwind", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
            members: orgMembers.map((actorId) => ({ membershipId: `orgmem_${actorId}`, actorId, role: actorId === admin ? "org:admin" : "org:member", sourceUpdatedAt: new Date(1_000) })),
          };
        },
      },
    });
    clerkDown = false;
    orgMembers = [owner, admin, member];
    await projection.reconcile(org);
    scopeId = randomUUID();
    await sql`INSERT INTO collaboration_directory (scope_id, runtime_id, owner_id, kind, organization_id, audience, authority_generation, metadata_revision, last_event_id, updated_at, app_id, app_name, app_state, app_access)
      VALUES (${scopeId}, 'vps:owner', ${owner}, 'app', ${org}, 'current_membership', 1, 1, ${randomUUID()}, ${clock}, 'expenses', 'Expense approvals', 'active', 'full')`.execute(db);
    actor = member;
  });

  afterEach(async () => {
    await projection.shutdown();
    await destroyTestPlatformDb(fixture.db);
  });

  async function compose(activateOrgAudience?: (input: OrgAudienceActivation) => Promise<void>) {
    const composition = await createTeamOrg({
      env: { MATRIX_FLAGS: "all" }, db, now: () => clock,
      organizations: { repository: new PlatformOrganizationRepository(db, { now: () => clock }), projection },
      resolveActor: async () => actor,
      resolveMemberProfiles: async (ids) => new Map(ids.map((id) => [id, { displayName: id === owner ? "Maya Chen" : id === member ? "Leo" : "Rosa" }])),
      ...(activateOrgAudience ? { activateOrgAudience } : {}),
    });
    const call = (method: string, path: string, body?: unknown) => composition.routes.request(path, {
      method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    });
    return { call, access: composition.appAccess! };
  }
  const app = async () => (await compose()).call;

  // What the gateway publishes when the owner stops sharing: the audience is cleared, the org stays.
  const stopSharing = () => sql`UPDATE collaboration_directory SET app_state = 'stopped', audience = NULL WHERE scope_id = ${scopeId}`.execute(db);
  // What the owner's gateway publishes once the org share is on again (a new share revision).
  const publishOrgAudience = () => sql`UPDATE collaboration_directory SET app_state = 'active', audience = 'current_membership',
    app_share_revision = coalesce(app_share_revision, 0) + 1, metadata_revision = metadata_revision + 1 WHERE scope_id = ${scopeId}`.execute(db);
  const viewerCard = async (call: Awaited<ReturnType<typeof app>>) => AppViewerSchema.parse(await (await call("GET", `/api/team/apps/${scopeId}/viewer`)).json());
  const requestRow = (requestId: string) => db.selectFrom("organization_access_requests").select(["state", "decided_by", "revision", "activation_attempts"])
    .where("request_id", "=", requestId).executeTakeFirstOrThrow();
  const auditActions = async () => (await db.selectFrom("organization_audit").select(["action", "actor_id", "subject_ref"]).orderBy("entry_id").execute())
    .filter((entry) => entry.action.startsWith("team.access_request."));
  const approve = (call: Awaited<ReturnType<typeof app>>, requestId: string, revision: number) =>
    call("POST", `/api/team/access-requests/${requestId}/decide`, { decision: "approve", revision, confirmOrgWide: true });

  it("a member sees the open card for a shared app; the owner sees Owner", async () => {
    const call = await app();
    expect(AppViewerSchema.parse(await (await call("GET", `/api/team/apps/${scopeId}/viewer`)).json())).toEqual({
      state: "open", scopeId, appName: "Expense approvals", sharedBy: "Maya Chen", organizationName: "Northwind", level: "Can use", openPath: `/shared/app/${scopeId}`,
    });
    actor = owner;
    expect((await (await call("GET", `/api/team/apps/${scopeId}/viewer`)).json()).level).toBe("Owner");
  });

  it("the card's level is what the owner's gateway allows: View only for a blocked app, none while it is unknown (codex #4128 P1-8)", async () => {
    const call = await app();
    const directory = new PlatformCollaborationRepository(db as never, { now: () => clock });
    let revision = 1;
    // The owner's gateway publishes the share; `access` comes from the bound readiness (blocked is read-only).
    const publish = (access?: "full" | "read_only") => {
      revision += 1;
      return directory.applyDirectoryEvent(CollaborationDirectoryEventSchema.parse({
        eventId: randomUUID(), scopeId, runtimeId: "vps:owner", ownerId: owner, kind: "app", organizationId: org, audience: "current_membership",
        app: {
          appId: "expenses", catalogId: randomUUID(), readinessId: randomUUID(), registrationIncarnation: "a".repeat(64), buildId: "b".repeat(64),
          shareRevision: revision, state: "active", name: "Expense approvals", ...(access ? { access } : {}),
        },
        authorityGeneration: 1, metadataRevision: revision, recipients: [],
      }));
    };
    expect(await publish("read_only")).toBe(true);
    expect(await viewerCard(call)).toMatchObject({ state: "open", level: "View only", openPath: `/shared/app/${scopeId}` });
    await publish("full");
    expect(await viewerCard(call)).toMatchObject({ state: "open", level: "Can use" });
    // A host bundle that does not publish access yet: no level, never a promised "Can use".
    await publish();
    const unknown = await viewerCard(call);
    expect(unknown).toMatchObject({ state: "open", openPath: `/shared/app/${scopeId}` });
    expect(unknown).not.toHaveProperty("level");
    actor = owner;
    expect(await viewerCard(call)).toMatchObject({ state: "open", level: "Owner" });
  });

  it("a non-member gets the same generic card for an existing app, a missing app and a malformed ref", async () => {
    const call = await app();
    actor = outsider;
    const existing = await (await call("GET", `/api/team/apps/${scopeId}/viewer`)).json();
    const missing = await (await call("GET", `/api/team/apps/${randomUUID()}/viewer`)).json();
    const malformed = await (await call("GET", "/api/team/apps/expenses/viewer")).json();
    expect(existing).toEqual({ state: "no_access" });
    expect(missing).toEqual(existing);
    expect(malformed).toEqual(existing);
  });

  it("after the owner stops sharing, the viewer sees who removed access and can request it again (L9.4)", async () => {
    await stopSharing();
    const call = await app();
    const viewer = AppViewerSchema.parse(await (await call("GET", `/api/team/apps/${scopeId}/viewer`)).json());
    expect(viewer).toMatchObject({ state: "request", removed: { by: "Maya Chen" } });
    const created = await call("POST", `/api/team/apps/${scopeId}/access-requests`, { level: "edit", message: "Need it for the Q1 close" });
    expect(created.status).toBe(201);
    expect(AccessRequestSchema.parse(await created.json())).toMatchObject({ requester: { displayName: "Leo" }, requestedLevel: "edit", grantableLevel: "use", state: "pending" });
    // A second request is the same pending request, not a new one.
    const again = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, {})).json());
    const after = AppViewerSchema.parse(await (await call("GET", `/api/team/apps/${scopeId}/viewer`)).json());
    expect(after).toMatchObject({ state: "request", pendingRequest: { requestId: again.requestId, state: "pending" } });
  });

  it.each(["pending", "approving"])("closes a %s request if the requester leaves before approval settles", async (state) => {
    await stopSharing();
    const { call, access } = await compose();
    const request = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, {})).json());
    actor = owner;
    if (state === "approving") expect((await approve(call, request.requestId, request.revision)).status).toBe(200);
    orgMembers = orgMembers.filter((id) => id !== member);
    await projection.reconcile(org);
    await publishOrgAudience();
    if (state === "pending") expect((await approve(call, request.requestId, request.revision)).status).toBe(200);
    else expect(await access.settleActivations()).toBe(0);
    expect((await requestRow(request.requestId)).state).toBe("expired");
    expect(await auditActions()).not.toContainEqual(expect.objectContaining({ action: "team.access_request.approved" }));
  });

  it("leaves approval pending when fresh requester membership cannot be verified", async () => {
    await stopSharing();
    const { call, access } = await compose();
    const request = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, {})).json());
    actor = owner;
    expect((await approve(call, request.requestId, request.revision)).status).toBe(200);
    await publishOrgAudience();
    clock = new Date(clock.getTime() + 61_000);
    clerkDown = true;
    expect(await access.settleActivations()).toBe(0);
    expect((await requestRow(request.requestId)).state).toBe("approving");
    clerkDown = false;
    clock = new Date(clock.getTime() + 11_000);
    expect(await access.settleActivations()).toBe(1);
    expect((await requestRow(request.requestId)).state).toBe("approved");
  });

  it("refuses a request for an app the member can already open, so such requests never fill the owner's queue (codex #4128 r2 P1-7)", async () => {
    const call = await app();
    expect((await viewerCard(call)).state).toBe("open");
    const refused = await call("POST", `/api/team/apps/${scopeId}/access-requests`, { message: "please" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "You already have access" });
    expect(await db.selectFrom("organization_access_requests").select("request_id").where("subject_ref", "=", scopeId).execute()).toEqual([]);
    // Once the owner stops sharing, the same member can ask.
    await stopSharing();
    expect((await call("POST", `/api/team/apps/${scopeId}/access-requests`, { message: "please" })).status).toBe(201);
  });

  it("checks the share inside the creation transaction: a share that came on after the first read is not requested (codex #4128 r2 P1-7)", async () => {
    await stopSharing();
    await compose(); // bootstraps the team tables
    // The membership check runs after the service's first read of the stopped share and before its transaction.
    const access = new TeamAppAccess({
      db, now: () => clock,
      isCurrentMember: async () => { await publishOrgAudience(); return true; },
    });
    await expect(access.createRequest({ actorId: member, scopeId, level: "use" })).rejects.toMatchObject({ code: "conflict", publicMessage: "You already have access" });
    expect(await db.selectFrom("organization_access_requests").select("request_id").where("subject_ref", "=", scopeId).execute()).toEqual([]);
  });

  it("only the app owner lists and decides: a member and an org admin get 403; a decision applies once at its revision", async () => {
    await stopSharing();
    const call = await app();
    const request = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, { message: "please" })).json());
    expect((await call("GET", `/api/team/apps/${scopeId}/access-requests`)).status).toBe(403);
    expect((await call("POST", `/api/team/access-requests/${request.requestId}/decide`, { decision: "deny", revision: request.revision })).status).toBe(403);
    // An org admin is not the owner of a member's personal app: no message, no decision (codex #4128 P0-5).
    actor = admin;
    const adminList = await call("GET", `/api/team/apps/${scopeId}/access-requests`);
    expect(adminList.status).toBe(403);
    expect(JSON.stringify(await adminList.json())).not.toContain("please");
    expect(AccessRequestListSchema.parse(await (await call("GET", "/api/team/access-requests")).json()).requests).toEqual([]);
    expect((await call("POST", `/api/team/access-requests/${request.requestId}/decide`, { decision: "deny", revision: request.revision })).status).toBe(403);
    expect((await db.selectFrom("organization_access_requests").select(["state", "decided_by"]).where("request_id", "=", request.requestId).executeTakeFirstOrThrow()))
      .toEqual({ state: "pending", decided_by: null });
    actor = owner;
    const list = AccessRequestListSchema.parse(await (await call("GET", `/api/team/apps/${scopeId}/access-requests`)).json());
    expect(list.requests.map((entry) => entry.message)).toEqual(["please"]);
    const mine = AccessRequestListSchema.parse(await (await call("GET", "/api/team/access-requests?appId=expenses")).json());
    expect(mine.requests.map((entry) => entry.requestId)).toEqual([request.requestId]);
    expect(AccessRequestListSchema.parse(await (await call("GET", "/api/team/access-requests?appId=other")).json()).requests).toEqual([]);
    const decided = await call("POST", `/api/team/access-requests/${request.requestId}/decide`, { decision: "deny", revision: request.revision });
    expect(decided.status).toBe(200);
    expect((await decided.json()).state).toBe("denied");
    expect((await call("POST", `/api/team/access-requests/${request.requestId}/decide`, { decision: "deny", revision: request.revision })).status).toBe(409);
    expect((await call("POST", `/api/team/access-requests/${request.requestId}/decide`, { decision: "maybe", revision: 1 })).status).toBe(422);
  });

  it("the owner check never depends on Clerk: an admin is refused and the owner still decides while the role refresh is down", async () => {
    await stopSharing();
    const call = await app();
    const request = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, { message: "please" })).json());
    clerkDown = true;
    actor = admin;
    expect((await call("GET", `/api/team/apps/${scopeId}/access-requests`)).status).toBe(403);
    expect((await call("POST", `/api/team/access-requests/${request.requestId}/decide`, { decision: "deny", revision: request.revision })).status).toBe(403);
    actor = owner;
    expect(AccessRequestListSchema.parse(await (await call("GET", `/api/team/apps/${scopeId}/access-requests`)).json()).requests).toHaveLength(1);
  });

  it("a request expires after 14 days and can no longer be decided", async () => {
    await stopSharing();
    const call = await app();
    const request = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, {})).json());
    clock = new Date(clock.getTime() + 15 * 86_400_000);
    actor = owner;
    expect((await approve(call, request.requestId, request.revision)).status).toBe(409);
    const list = AccessRequestListSchema.parse(await (await call("GET", `/api/team/apps/${scopeId}/access-requests`)).json());
    expect(list.requests).toEqual([]);
  });

  describe("approving restores access (codex #4128 P0-4)", () => {
    async function requested(activateOrgAudience?: (input: OrgAudienceActivation) => Promise<void>) {
      await stopSharing();
      const { call, access } = await compose(activateOrgAudience);
      const request = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, { message: "please" })).json());
      return { call, access, request };
    }

    it("approve needs the explicit confirmation that everyone in the org gains access", async () => {
      const { call, request } = await requested();
      actor = owner;
      const decide = (body: unknown) => call("POST", `/api/team/access-requests/${request.requestId}/decide`, body);
      expect((await decide({ decision: "approve", revision: request.revision })).status).toBe(422);
      expect((await decide({ decision: "approve", revision: request.revision, confirmOrgWide: false })).status).toBe(422);
      expect((await decide({ decision: "deny", revision: request.revision, confirmOrgWide: true })).status).toBe(422);
      expect((await requestRow(request.requestId)).state).toBe("pending");
    });

    it("turns the org audience on through the owner's computer, and the requester's card opens", async () => {
      const activations: OrgAudienceActivation[] = [];
      const { call, request } = await requested(async (input) => { activations.push(input); await publishOrgAudience(); });
      expect((await viewerCard(call)).state).toBe("request");
      actor = owner;
      const decided = await approve(call, request.requestId, request.revision);
      expect(decided.status).toBe(200);
      expect(AccessRequestSchema.parse(await decided.json())).toMatchObject({ requestId: request.requestId, state: "approved" });
      expect(activations).toHaveLength(1);
      expect(activations[0]).toMatchObject({ requestId: request.requestId, scopeId, ownerId: owner, runtimeId: "vps:owner", organizationId: org, appId: "expenses", expectedShareRevision: null });
      expect(await auditActions()).toEqual([{ action: "team.access_request.approved", actor_id: owner, subject_ref: scopeId }]);
      actor = member;
      expect(await viewerCard(call)).toMatchObject({ state: "open", openPath: `/shared/app/${scopeId}` });
    });

    it("stays approved-pending-activation until the directory shows the org audience on, then settles once with its audit entry", async () => {
      const { call, request } = await requested(); // production wiring today: no platform-to-home activation channel
      actor = owner;
      const decided = AccessRequestSchema.parse(await (await approve(call, request.requestId, request.revision)).json());
      expect(decided).toMatchObject({ state: "approving", revision: request.revision + 1 });
      expect(await auditActions()).toEqual([]);
      // The owner still sees it (it is not done), and nothing was granted yet.
      expect(AccessRequestListSchema.parse(await (await call("GET", "/api/team/access-requests?appId=expenses")).json()).requests.map((entry) => entry.state)).toEqual(["approving"]);
      actor = member;
      const waiting = await viewerCard(call);
      expect(waiting).toMatchObject({ state: "request", pendingRequest: { requestId: request.requestId, state: "approving" } });
      // Asking again while the approval is in flight returns the same request, not a second one.
      expect(AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, {})).json()).requestId).toBe(request.requestId);
      // The owner's gateway turns the share on (the share dialog's own revision-checked operation) and publishes it.
      await publishOrgAudience();
      expect((await viewerCard(call)).state).toBe("open");
      actor = owner;
      expect(AccessRequestListSchema.parse(await (await call("GET", `/api/team/apps/${scopeId}/access-requests`)).json()).requests).toEqual([]);
      expect(await requestRow(request.requestId)).toMatchObject({ state: "approved", decided_by: owner, revision: request.revision + 2 });
      await call("GET", "/api/team/access-requests");
      expect(await auditActions()).toEqual([{ action: "team.access_request.approved", actor_id: owner, subject_ref: scopeId }]);
    });

    it("approves at once, without asking the owner's computer, when the org audience is already on", async () => {
      const activations: OrgAudienceActivation[] = [];
      const { call, request } = await requested(async (input) => { activations.push(input); });
      await publishOrgAudience();
      actor = owner;
      expect((await (await approve(call, request.requestId, request.revision)).json()).state).toBe("approved");
      expect(activations).toEqual([]);
      expect(await auditActions()).toHaveLength(1);
    });

    it("retries a failed activation a bounded number of times; the owner can re-arm it or deny instead", async () => {
      let calls = 0;
      const { call, access, request } = await requested(async () => { calls += 1; throw new Error("owner computer offline"); });
      actor = owner;
      expect((await (await approve(call, request.requestId, request.revision)).json()).state).toBe("approving");
      for (let sweep = 0; sweep < ACTIVATION_MAX_ATTEMPTS + 3; sweep += 1) await access.sweep();
      expect(calls).toBe(ACTIVATION_MAX_ATTEMPTS);
      expect(await requestRow(request.requestId)).toMatchObject({ state: "approving", activation_attempts: ACTIVATION_MAX_ATTEMPTS });
      // Approving again at the current revision re-arms the retry budget; a stale revision is refused.
      expect((await approve(call, request.requestId, request.revision)).status).toBe(409);
      expect((await approve(call, request.requestId, request.revision + 1)).status).toBe(200);
      expect(calls).toBe(ACTIVATION_MAX_ATTEMPTS + 1);
      const denied = await call("POST", `/api/team/access-requests/${request.requestId}/decide`, { decision: "deny", revision: request.revision + 2 });
      expect((await denied.json()).state).toBe("denied");
      await publishOrgAudience();
      await access.sweep();
      expect((await requestRow(request.requestId)).state).toBe("denied");
      expect(await auditActions()).toEqual([{ action: "team.access_request.denied", actor_id: owner, subject_ref: scopeId }]);
    });

    it("answers the owner even when the owner's computer never replies to the activation", async () => {
      const { request } = await requested();
      let asked = 0;
      const access = new TeamAppAccess({
        db, now: () => clock, isCurrentMember: async () => true, activationTimeoutMs: 25,
        activateOrgAudience: () => { asked += 1; return new Promise<void>(() => undefined); }, // ignores its signal
      });
      const decided = await access.decide({ actorId: owner, requestId: request.requestId, decision: "approve", revision: request.revision });
      expect(decided.state).toBe("approving");
      expect(asked).toBe(1);
    }, 4_000);

    it("upgrades a database created before approvals had an activation step", async () => {
      await compose(); // bootstraps the current generation
      await sql`ALTER TABLE organization_access_requests DROP COLUMN activation_attempts`.execute(db);
      await sql`ALTER TABLE organization_access_requests DROP CONSTRAINT organization_access_requests_state_check`.execute(db);
      await sql`ALTER TABLE organization_access_requests ADD CONSTRAINT organization_access_requests_state_check
        CHECK (state IN ('pending', 'approved', 'denied', 'expired'))`.execute(db);
      await sql`UPDATE platform_schema_revisions SET generation = 2, fingerprint = 'ws11-team-org-a3-access-requests-audit-v2' WHERE scope = 'team-org'`.execute(db);
      const { call, request } = await requested(); // createTeamOrg bootstraps again
      actor = owner;
      expect((await (await approve(call, request.requestId, request.revision)).json()).state).toBe("approving");
      expect(await requestRow(request.requestId)).toMatchObject({ state: "approving", activation_attempts: 0 });
    });

    it("an approval that is never activated expires with the request and frees the requester to ask again", async () => {
      const { call, access, request } = await requested();
      actor = owner;
      await approve(call, request.requestId, request.revision);
      clock = new Date(clock.getTime() + 15 * 86_400_000);
      // Too late: an audience that comes on after the request expired does not approve it.
      await publishOrgAudience();
      await access.sweep();
      expect((await requestRow(request.requestId)).state).toBe("expired");
      expect(await auditActions()).toEqual([]);
      await stopSharing();
      actor = member;
      const again = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, {})).json());
      expect(again).toMatchObject({ state: "pending" });
      expect(again.requestId).not.toBe(request.requestId);
    });
  });

  it("refuses a message over 280 characters and an oversize body", async () => {
    await stopSharing();
    const call = await app();
    expect((await call("POST", `/api/team/apps/${scopeId}/access-requests`, { message: "x".repeat(281) })).status).toBe(422);
    expect((await call("POST", `/api/team/apps/${scopeId}/access-requests`, { message: "x".repeat(5_000) })).status).toBe(413);
  });

  it("a fresh request replaces one that expired before the sweep, and the owner query param is validated", async () => {
    await stopSharing();
    const call = await app();
    const first = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, {})).json());
    clock = new Date(clock.getTime() + 15 * 86_400_000);
    const second = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, {})).json());
    expect(second.requestId).not.toBe(first.requestId);
    actor = owner;
    expect((await call("GET", "/api/team/access-requests?appId=bad id")).status).toBe(422);
    expect((await call("GET", "/api/team/access-requests?appId=expenses&extra=1")).status).toBe(422);
  });

  it("never offers the owner an Open link the shared route would refuse (#4127)", async () => {
    await stopSharing();
    const call = await app();
    actor = owner;
    expect(await (await call("GET", `/api/team/apps/${scopeId}/viewer`)).json()).toEqual({ state: "owner", scopeId, appName: "Expense approvals", organizationName: "Northwind" });
  });

  describe("codex #4128 round 3", () => {
    it("P1-6: an owner who is no longer in the organization gets their own app's card, not a shared Open link", async () => {
      const call = await app();
      actor = owner;
      expect(await viewerCard(call)).toMatchObject({ state: "open", level: "Owner" });
      // The owner leaves the organization while the share is still published as active.
      orgMembers = [admin, member];
      await projection.reconcile(org);
      expect(await (await call("GET", `/api/team/apps/${scopeId}/viewer`)).json()).toEqual({ state: "owner", scopeId, appName: "Expense approvals", organizationName: "Northwind" });
    });

    it("P1-4: a scope id in upper case is the same app: one request, stored and listed under the directory's id", async () => {
      await stopSharing();
      const { call, access } = await compose();
      const upper = scopeId.toUpperCase();
      const first = await call("POST", `/api/team/apps/${upper}/access-requests`, { message: "please" });
      expect(first.status).toBe(201);
      const created = AccessRequestSchema.parse(await first.json());
      expect(created.scopeId).toBe(scopeId);
      // The same person asking with the lower-case id gets the same request, not a second one.
      const again = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, {})).json());
      expect(again.requestId).toBe(created.requestId);
      expect(await db.selectFrom("organization_access_requests").select("subject_ref").execute()).toEqual([{ subject_ref: scopeId }]);
      expect(await viewerCard(call)).toMatchObject({ state: "request", pendingRequest: { requestId: created.requestId } });
      expect(AppViewerSchema.parse(await (await call("GET", `/api/team/apps/${upper}/viewer`)).json())).toMatchObject({ state: "request", scopeId, pendingRequest: { requestId: created.requestId } });
      actor = owner;
      for (const path of [`/api/team/access-requests`, `/api/team/apps/${upper}/access-requests`]) {
        expect(AccessRequestListSchema.parse(await (await call("GET", path)).json()).requests.map((request) => request.requestId)).toEqual([created.requestId]);
      }
      // An approval settles when the share comes on, whatever case the request arrived in.
      expect((await (await approve(call, created.requestId, created.revision)).json()).state).toBe("approving");
      await publishOrgAudience();
      await access.sweep();
      expect((await requestRow(created.requestId)).state).toBe("approved");
      actor = member;
      expect(AppViewerSchema.parse(await (await call("GET", `/api/team/apps/${upper}/viewer`)).json())).toMatchObject({ state: "open", scopeId, openPath: `/shared/app/${scopeId}` });
    });

    it("P1-4: the migration moves requests stored under another case to the directory's id, keeping one open request per person", async () => {
      await compose(); // bootstraps the current generation
      const scopeId = "abcdefab-cdef-4abc-8def-abcdefabcdef";
      await sql`INSERT INTO collaboration_directory (scope_id, runtime_id, owner_id, kind, organization_id, audience, authority_generation, metadata_revision, last_event_id, updated_at, app_id, app_name, app_state)
        VALUES (${scopeId}, 'vps:owner', ${owner}, 'app', ${org}, NULL, 1, 1, ${randomUUID()}, ${clock}, 'budget', 'Budget', 'stopped')`.execute(db);
      const upper = scopeId.toUpperCase();
      const mixed = `${scopeId.slice(0, 18).toUpperCase()}${scopeId.slice(18)}`;
      const row = (subjectRef: string, requester: string, state: string, minutesAgo: number) => ({
        request_id: randomUUID(), organization_id: org, kind: "app_access" as const, subject_ref: subjectRef, requester_actor_id: requester, requester_email: null,
        requested_level: "use", message: null, state: state as "pending", expires_at: new Date(clock.getTime() + 86_400_000), decided_by: null, created_at: new Date(clock.getTime() - minutesAgo * 60_000),
      });
      const rows = [row(scopeId, member, "pending", 30), row(upper, member, "pending", 20), row(mixed, member, "pending", 10), row(upper, admin, "pending", 5), row(mixed, admin, "denied", 4)];
      await db.insertInto("organization_access_requests").values(rows).execute();
      const rerun = async () => {
        await sql`UPDATE platform_schema_revisions SET generation = 8, fingerprint = 'ws11-team-org-b2-access-approval-activation-v8' WHERE scope = 'team-org'`.execute(db);
        await bootstrapTeamOrgDatabase(db);
        return db.selectFrom("organization_access_requests").select(["request_id", "subject_ref", "state", "revision"]).orderBy("created_at").execute();
      };
      const migrated = await rerun();
      expect(migrated.map((entry) => entry.subject_ref)).toEqual(Array.from({ length: 5 }, () => scopeId));
      // Each person keeps their oldest open request; a later duplicate under another case is closed.
      expect(migrated.map((entry) => entry.state)).toEqual(["pending", "expired", "expired", "pending", "denied"]);
      expect(await rerun()).toEqual(migrated);
      actor = owner;
      const listed = AccessRequestListSchema.parse(await (await (await compose()).call("GET", `/api/team/apps/${scopeId}/access-requests`)).json());
      expect(listed.requests.map((request) => request.requestId).sort()).toEqual([rows[0]!.request_id, rows[3]!.request_id].sort());
    });
  });
});
