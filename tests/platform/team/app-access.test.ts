import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessRequestListSchema, AccessRequestSchema, AppViewerSchema } from "../../../packages/contracts/src/team-org.js";
import { bootstrapPlatformCollaborationDatabase } from "../../../packages/platform/src/collaboration/database.js";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { createOrganizationMembershipProjection } from "../../../packages/platform/src/organizations/projection.js";
import { PlatformOrganizationRepository } from "../../../packages/platform/src/organizations/repository.js";
import type { TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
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
  let adminRole = "org:admin";
  let clerkDown = false;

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
        listOrganizationsForActor: async (actorId) => ([owner, admin, member].includes(actorId) ? [org] : []),
        listMembers: async () => {
          if (clerkDown) throw new Error("Clerk upstream responded 503");
          return {
          organization: { organizationId: org, name: "Northwind", slug: "northwind", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
          members: [owner, admin, member].map((actorId) => ({ membershipId: `orgmem_${actorId}`, actorId, role: actorId === admin ? adminRole : "org:member", sourceUpdatedAt: new Date(1_000) })),
          };
        },
      },
    });
    adminRole = "org:admin";
    clerkDown = false;
    await projection.reconcile(org);
    scopeId = randomUUID();
    await sql`INSERT INTO collaboration_directory (scope_id, runtime_id, owner_id, kind, organization_id, audience, authority_generation, metadata_revision, last_event_id, updated_at, app_id, app_name, app_state)
      VALUES (${scopeId}, 'vps:owner', ${owner}, 'app', ${org}, 'current_membership', 1, 1, ${randomUUID()}, ${clock}, 'expenses', 'Expense approvals', 'active')`.execute(db);
    actor = member;
  });

  afterEach(async () => {
    await projection.shutdown();
    await destroyTestPlatformDb(fixture.db);
  });

  async function app() {
    const composition = await createTeamOrg({
      env: { MATRIX_FLAGS: "all" }, db, now: () => clock,
      organizations: { repository: new PlatformOrganizationRepository(db, { now: () => clock }), projection },
      resolveActor: async () => actor,
      resolveMemberProfiles: async (ids) => new Map(ids.map((id) => [id, { displayName: id === owner ? "Maya Chen" : id === member ? "Leo" : "Rosa" }])),
    });
    return (method: string, path: string, body?: unknown) => composition.routes.request(path, {
      method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    });
  }

  // What the gateway publishes when the owner stops sharing: the audience is cleared, the org stays.
  const stopSharing = () => sql`UPDATE collaboration_directory SET app_state = 'stopped', audience = NULL WHERE scope_id = ${scopeId}`.execute(db);

  it("a member sees the open card for a shared app; the owner sees Owner", async () => {
    const call = await app();
    expect(AppViewerSchema.parse(await (await call("GET", `/api/team/apps/${scopeId}/viewer`)).json())).toEqual({
      state: "open", scopeId, appName: "Expense approvals", sharedBy: "Maya Chen", organizationName: "Northwind", level: "Can use", openPath: `/shared/app/${scopeId}`,
    });
    actor = owner;
    expect((await (await call("GET", `/api/team/apps/${scopeId}/viewer`)).json()).level).toBe("Owner");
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
    expect(after.state === "request" && after.pendingRequest?.requestId).toBe(again.requestId);
  });

  it("only the owner or an org admin lists and decides; a decision applies once at its revision", async () => {
    await stopSharing();
    const call = await app();
    const request = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, { message: "please" })).json());
    expect((await call("GET", `/api/team/apps/${scopeId}/access-requests`)).status).toBe(403);
    expect((await call("POST", `/api/team/access-requests/${request.requestId}/decide`, { decision: "approve", revision: request.revision })).status).toBe(403);
    actor = owner;
    const list = AccessRequestListSchema.parse(await (await call("GET", `/api/team/apps/${scopeId}/access-requests`)).json());
    expect(list.requests.map((entry) => entry.message)).toEqual(["please"]);
    const mine = AccessRequestListSchema.parse(await (await call("GET", "/api/team/access-requests?appId=expenses")).json());
    expect(mine.requests.map((entry) => entry.requestId)).toEqual([request.requestId]);
    expect(AccessRequestListSchema.parse(await (await call("GET", "/api/team/access-requests?appId=other")).json()).requests).toEqual([]);
    actor = admin;
    expect(AccessRequestListSchema.parse(await (await call("GET", "/api/team/access-requests")).json()).requests).toEqual([]);
    const decided = await call("POST", `/api/team/access-requests/${request.requestId}/decide`, { decision: "approve", revision: request.revision });
    expect(decided.status).toBe(200);
    expect((await decided.json()).state).toBe("approved");
    actor = owner;
    expect((await call("POST", `/api/team/access-requests/${request.requestId}/decide`, { decision: "deny", revision: request.revision })).status).toBe(409);
    expect((await call("POST", `/api/team/access-requests/${request.requestId}/decide`, { decision: "maybe", revision: 1 })).status).toBe(422);
  });

  it("a request expires after 14 days and can no longer be decided", async () => {
    await stopSharing();
    const call = await app();
    const request = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, {})).json());
    clock = new Date(clock.getTime() + 15 * 86_400_000);
    actor = owner;
    expect((await call("POST", `/api/team/access-requests/${request.requestId}/decide`, { decision: "approve", revision: request.revision })).status).toBe(409);
    const list = AccessRequestListSchema.parse(await (await call("GET", `/api/team/apps/${scopeId}/access-requests`)).json());
    expect(list.requests).toEqual([]);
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

  it("a just-demoted admin can no longer read or decide requests (#4127: refreshes the role first)", async () => {
    await stopSharing();
    const call = await app();
    const request = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, { message: "please" })).json());
    actor = admin;
    expect((await call("GET", `/api/team/apps/${scopeId}/access-requests`)).status).toBe(200);
    adminRole = "org:member"; // Clerk demotes Rosa; the local evidence is seconds old.
    expect((await call("GET", `/api/team/apps/${scopeId}/access-requests`)).status).toBe(403);
    expect((await call("POST", `/api/team/access-requests/${request.requestId}/decide`, { decision: "approve", revision: request.revision })).status).toBe(403);
  });

  it("refuses an admin decision when the role refresh fails, instead of trusting the stored role (#4127)", async () => {
    await stopSharing();
    const call = await app();
    const request = AccessRequestSchema.parse(await (await call("POST", `/api/team/apps/${scopeId}/access-requests`, { message: "please" })).json());
    actor = admin;
    clerkDown = true;
    expect((await call("GET", `/api/team/apps/${scopeId}/access-requests`)).status).toBe(503);
    expect((await call("POST", `/api/team/access-requests/${request.requestId}/decide`, { decision: "approve", revision: request.revision })).status).toBe(503);
    clerkDown = false;
    actor = owner;
    expect(AccessRequestListSchema.parse(await (await call("GET", `/api/team/apps/${scopeId}/access-requests`)).json()).requests).toHaveLength(1);
  });
});
