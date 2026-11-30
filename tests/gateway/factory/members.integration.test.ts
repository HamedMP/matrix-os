/**
 * Factory project members bound to spec 2689 project access (spec 2730 "Who
 * can do what"). The real capability evaluator decides over a real owner
 * collaboration schema; only the organization membership source is faked.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { CollaborationAuthorizationError } from "../../../packages/gateway/src/collaboration/authority-error.js";
import { CollaborationCapabilityEvaluator } from "../../../packages/gateway/src/collaboration/capability-evaluator.js";
import { bootstrapCollaborationDatabase } from "../../../packages/gateway/src/collaboration/database.js";
import type { OrganizationPrecondition } from "../../../packages/gateway/src/collaboration/organization-precondition.js";
import { CollaborationRepository } from "../../../packages/gateway/src/collaboration/repository.js";
import { createFactoryMembers, factoryCollaborationAccess, FACTORY_MEMBER_CACHE_TTL_MS, type FactoryMembers } from "../../../packages/gateway/src/server/factory-members.js";
import { createCollaborationTestDatabase, type CollaborationTestDatabase } from "../collaboration-test-support.js";

const OWNER = "user_factory_owner";
const MEMBER = "user_factory_member";
const OUTSIDER = "user_factory_outsider";
const ORG = "org_factory_team";
const SHARED = "proj_shared0001";
const PRIVATE = "proj_private001";
const ARCHIVED = "proj_archive001";
const SLUGS: Record<string, string> = { "matrix-os": SHARED, secret: PRIVATE, old: ARCHIVED };

describe("factory project members (spec 2689 project access)", () => {
  let fixture: CollaborationTestDatabase;
  let orgMembers: Set<string>;
  let clock: number;
  let members: FactoryMembers;
  let failPolicy: boolean;
  const logs: string[] = [];

  async function scope(id: string, projectId: string, lifecycle: "private" | "shared" | "archived") {
    const repository = new CollaborationRepository(fixture.db, { now: () => new Date("2026-11-01T00:00:00.000Z") });
    await repository.createDirectScope({ scopeId: id, organizationId: ORG, ownerId: OWNER, kind: "project", resourceId: projectId, authorityRuntimeId: "runtime_owner" });
    await fixture.db.updateTable("collaboration_scopes").set({ lifecycle }).where("id", "=", id).execute();
  }

  function precondition(): OrganizationPrecondition {
    return {
      async require({ actorId, organizationId }) {
        if (failPolicy) throw new Error("PolicyStoreDown");
        if (organizationId !== ORG || !orgMembers.has(actorId)) throw new CollaborationAuthorizationError("not_found", "Current membership is required");
        return { expiresAt: "2999-01-01T00:00:00.000Z", membershipEpoch: "1" };
      },
      registerSource() {},
      describe: () => ({ source: "registered" }),
    };
  }

  function build(overrides: Partial<Parameters<typeof createFactoryMembers>[0]> = {}) {
    const evaluator = new CollaborationCapabilityEvaluator({ db: fixture.db as never, organizationPrecondition: precondition() });
    return createFactoryMembers({
      ownerId: OWNER,
      collaboration: { db: fixture.db as never, decide: (input) => evaluator.decide(input) },
      projects: {
        async getProject(slug) {
          const id = SLUGS[slug];
          return id ? { ok: true, project: { id, slug } } : { ok: false, status: 404, error: { code: "not_found" } };
        },
      },
      runs: { getRun: async (runId) => (runId === "run_shared0001" ? { project_id: SHARED } : runId === "run_private01" ? { project_id: PRIVATE } : undefined) },
      now: () => clock,
      log: (message) => logs.push(message),
      ...overrides,
    });
  }

  beforeEach(async () => {
    fixture = await createCollaborationTestDatabase();
    await bootstrapChatDatabase(fixture.db);
    await bootstrapCollaborationDatabase(fixture.db as never);
    orgMembers = new Set([OWNER, MEMBER]);
    clock = Date.parse("2026-11-29T12:00:00.000Z");
    failPolicy = false;
    logs.length = 0;
    await scope("10000000-0000-4000-8000-000000000001", SHARED, "shared");
    await scope("10000000-0000-4000-8000-000000000002", PRIVATE, "private");
    await scope("10000000-0000-4000-8000-000000000003", ARCHIVED, "archived");
    members = build();
  });

  afterEach(async () => {
    await fixture.destroy();
  });

  // Fault detected: members of a shared project could not steer (Phase 1 bound "owner only"), or
  // private and archived projects leaked steering rights to organization members.
  it("grants a current organization member only the owner's shared projects", async () => {
    expect(await members.memberProjects(MEMBER)).toEqual([SHARED]);
    expect(await members.isProjectMember(SHARED, MEMBER)).toBe(true);
    expect(await members.isProjectMember(PRIVATE, MEMBER)).toBe(false);
    expect(await members.isProjectMember(ARCHIVED, MEMBER)).toBe(false);
    expect(await members.isMemberOfProjectSlug(MEMBER, "matrix-os")).toBe(true);
    expect(await members.isMemberOfProjectSlug(MEMBER, "secret")).toBe(false);
    expect(await members.isMemberOfProjectSlug(MEMBER, "missing")).toBe(false);
  });

  it("treats someone outside the organization, and an unmapped actor, as anyone else", async () => {
    expect(await members.memberProjects(OUTSIDER)).toEqual([]);
    expect(await members.isProjectMember(SHARED, OUTSIDER)).toBe(false);
    expect(await members.isProjectMember(SHARED, null)).toBe(false);
    expect(await members.isMemberOfProjectSlug(null, "matrix-os")).toBe(false);
  });

  it("keeps the owner a member of every project without asking the policy", async () => {
    failPolicy = true;
    expect(await members.isProjectMember(PRIVATE, OWNER)).toBe(true);
    expect(await members.isMemberOfProjectSlug(OWNER, "secret")).toBe(true);
    expect(await members.canReach(OWNER, { employeeId: "emp_rex000001" })).toBe(true);
  });

  // Fault detected: a member who left the organization kept steering until the gateway restarted.
  it("stops granting within the cache window after the member leaves the organization", async () => {
    expect(await members.isProjectMember(SHARED, MEMBER)).toBe(true);
    orgMembers.delete(MEMBER);
    expect(await members.isProjectMember(SHARED, MEMBER)).toBe(true);
    clock += FACTORY_MEMBER_CACHE_TTL_MS + 1;
    expect(await members.isProjectMember(SHARED, MEMBER)).toBe(false);
  });

  it("fails closed when the policy is unavailable, never granting", async () => {
    failPolicy = true;
    await expect(members.memberProjects(MEMBER)).rejects.toThrow();
  });

  it("lets members reach runs of their projects but never an employee's direct thread", async () => {
    expect(await members.canReach(MEMBER, { runId: "run_shared0001" })).toBe(true);
    expect(await members.canReach(MEMBER, { runId: "run_private01" })).toBe(false);
    expect(await members.canReach(MEMBER, { runId: "run_missing01" })).toBe(false);
    expect(await members.canReach(MEMBER, { employeeId: "emp_rex000001" })).toBe(false);
  });

  it("knows no GitHub login without a linked profile", async () => {
    expect(await members.directory.userForGithubLogin!("octocat")).toBeNull();
  });

  it("binds the gateway's collaboration runtime, and none without it", async () => {
    expect(factoryCollaborationAccess(null, { kysely: fixture.db as never })).toBeNull();
    const access = factoryCollaborationAccess({ capabilities: undefined as never, organizationPrecondition: precondition() }, { kysely: fixture.db as never });
    expect(await build({ collaboration: access }).memberProjects(MEMBER)).toEqual([SHARED]);
  });

  it("only the owner steers when collaboration is not set up on this computer", async () => {
    const solo = build({ collaboration: null });
    expect(await solo.memberProjects(MEMBER)).toEqual([]);
    expect(await solo.isProjectMember(SHARED, MEMBER)).toBe(false);
    expect(await solo.isProjectMember(SHARED, OWNER)).toBe(true);
  });
});
