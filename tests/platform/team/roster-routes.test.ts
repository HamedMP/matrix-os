import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TeamRosterPageSchema } from "../../../packages/contracts/src/team-org.js";
import { bootstrapPlatformOrganizationDatabase, type OrganizationPlatformDatabase } from "../../../packages/platform/src/organizations/database.js";
import { createOrgOwnership } from "../../../packages/platform/src/organizations/ownership.js";
import { createOrganizationMembershipProjection } from "../../../packages/platform/src/organizations/projection.js";
import { PlatformOrganizationRepository } from "../../../packages/platform/src/organizations/repository.js";
import { createTeamOrgGate } from "../../../packages/platform/src/team/feature-gate.js";
import { createTeamOrg } from "../../../packages/platform/src/team/wiring.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

const org = "org_2team00000000000000000001";
const admin = "user_admin00000000000000000";
const member = "user_member0000000000000000";
const outsider = "user_outsider00000000000000";
const DEV_FLAGS = { MATRIX_FLAGS: "studio_v2,studio_v2_team_org" };

describe("Team roster route (spec 2789 A1)", () => {
  let fixture: TestPlatformDb;
  let repository: PlatformOrganizationRepository;
  let projection: ReturnType<typeof createOrganizationMembershipProjection>;
  let clock: Date;
  let members: string[];
  let actor: string | null;
  let env: NodeJS.ProcessEnv;

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    const db = fixture.db.kysely as unknown as Kysely<OrganizationPlatformDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    clock = new Date("2026-12-08T01:00:00.000Z");
    repository = new PlatformOrganizationRepository(db, { now: () => clock });
    members = [admin, member];
    actor = member;
    env = { ...DEV_FLAGS };
    projection = createOrganizationMembershipProjection({
      repository,
      now: () => clock,
      upstream: {
        listOrganizationsForActor: async (actorId) => (members.includes(actorId) ? [org] : []),
        listMembers: async () => ({
          organization: { organizationId: org, name: "Northwind", slug: "northwind", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
          members: members.map((actorId) => ({
            membershipId: `orgmem_${actorId}`,
            actorId,
            role: actorId === admin ? "org:admin" : "org:member",
            sourceUpdatedAt: new Date(1_000),
          })),
        }),
      },
    });
  });

  beforeEach(async () => {
    // The organization listing reconciles every org a member belongs to; the roster reads that projection.
    await projection.reconcile(org);
  });

  afterEach(async () => {
    await projection.shutdown();
    await destroyTestPlatformDb(fixture.db);
  });

  function app(options: { withOrganizations?: boolean } = {}) {
    const composition = createTeamOrg({
      env,
      organizations: options.withOrganizations === false ? undefined : { repository, projection },
      resolveActor: async () => actor,
      resolveMemberProfiles: async (actorIds) => new Map(actorIds.map((actorId) => [actorId, {
        displayName: actorId === admin ? "Rosa Admin" : "Leo Member",
        emailAddress: actorId === admin ? "rosa@northwind.test" : "leo@northwind.test",
      }])),
    });
    return { request: async (path: string) => (await composition).routes.request(path) };
  }

  it("lets a signed-out request learn nothing (401)", async () => {
    actor = null;
    const response = await app().request(`/api/organizations/${org}/team`);
    expect(response.status).toBe(401);
  });

  it("answers 503 unavailable, never 404, while the team-org flag is off", async () => {
    env = { MATRIX_FLAGS: "studio_v2" };
    const response = await app().request(`/api/organizations/${org}/team`);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
  });

  it("closes the gate when MATRIX_FLAGS forces the workstream flag off", async () => {
    env = { MATRIX_FLAGS: "all,-studio_v2_team_org" };
    expect((await app().request(`/api/organizations/${org}/team`)).status).toBe(503);
  });

  it("returns 503 when the organization projection is missing (misconfiguration is not not-found)", async () => {
    const response = await app({ withOrganizations: false }).request(`/api/organizations/${org}/team`);
    expect(response.status).toBe(503);
  });

  it("returns 503 when the projection has no Clerk upstream, so a loaded roster is never cleared as 'no access' (Greptile #4124)", async () => {
    const noUpstream = createOrganizationMembershipProjection({ repository, now: () => new Date() });
    try {
      const { routes } = await createTeamOrg({ env, organizations: { repository, projection: noUpstream }, resolveActor: async () => actor });
      const response = await routes.request(`/api/organizations/${org}/team`);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "Organizations unavailable" });
    } finally {
      await noUpstream.shutdown();
    }
  });

  it("gives a non-member the same generic 404 as an unknown organization", async () => {
    actor = outsider;
    const forOrg = await app().request(`/api/organizations/${org}/team`);
    const forMissing = await app().request("/api/organizations/org_2missing000000000000000001/team");
    expect(forOrg.status).toBe(404);
    expect(forMissing.status).toBe(404);
    expect(await forOrg.json()).toEqual(await forMissing.json());
  });

  it("lists verified members with the viewer role and a parseable page", async () => {
    const response = await app().request(`/api/organizations/${org}/team`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const page = TeamRosterPageSchema.parse(await response.json());
    expect(page.organization).toMatchObject({ organizationId: org, name: "Northwind", memberCount: 2 });
    expect(page.viewerRole).toBe("org:member");
    expect(page.members.map((entry) => [entry.displayName, entry.role])).toEqual([
      ["Rosa Admin", "org:admin"],
      ["Leo Member", "org:member"],
    ]);
    expect(Date.parse(page.observedAt)).not.toBeNaN();
  });

  it("drops a removed member once the stale projection refreshes", async () => {
    await app().request(`/api/organizations/${org}/team`);
    // Remove the admin upstream, then move past the 60 s positive-evidence window.
    members = [member];
    clock = new Date(clock.getTime() + 61_000);
    const page = TeamRosterPageSchema.parse(await (await app().request(`/api/organizations/${org}/team`)).json());
    expect(page.members.map((entry) => entry.actorId)).toEqual([member]);
    expect(page.organization.memberCount).toBe(1);
  });

  it("pages with an opaque cursor and refuses a forged one", async () => {
    const first = TeamRosterPageSchema.parse(await (await app().request(`/api/organizations/${org}/team?limit=1`)).json());
    expect(first.members).toHaveLength(1);
    expect(first.nextCursor).toBeDefined();
    const second = TeamRosterPageSchema.parse(await (await app().request(`/api/organizations/${org}/team?limit=1&cursor=${first.nextCursor}`)).json());
    expect(second.members.map((entry) => entry.actorId)).toEqual([member]);
    expect(second.nextCursor).toBeUndefined();
    const forged = Buffer.from("not-an-actor").toString("base64url");
    expect((await app().request(`/api/organizations/${org}/team?cursor=${forged}`)).status).toBe(422);
    expect((await app().request(`/api/organizations/${org}/team?limit=500`)).status).toBe(422);
  });
});

describe("Team org gate (swarm-stub featureGate, WS-2 F1 contract)", () => {
  it("turns a flag on only with every parent, and honours all and -name in MATRIX_FLAGS", async () => {
    const gate = (MATRIX_FLAGS: string) => createTeamOrgGate({ env: { MATRIX_FLAGS } });
    expect(await gate("studio_v2_team_org").isEnabled("studio_v2_team_org", "user_a")).toBe(false);
    expect(await gate("studio_v2,studio_v2_team_org").isEnabled("studio_v2_team_org", "user_a")).toBe(true);
    expect(await gate("studio_v2,studio_v2_team_org").isEnabled("team_invite_links", "user_a")).toBe(false);
    expect(await gate("studio_v2,studio_v2_team_org,team_invite_links").isEnabled("team_invite_links", "user_a")).toBe(true);
    expect(await gate("all").isEnabled("fde_fleets", "user_a")).toBe(true);
    expect(await gate("all,-studio_v2").isEnabled("team_invite_links", "user_a")).toBe(false);
    expect(await gate("all,-fde_fleets").isEnabled("fde_fleets", "user_a")).toBe(false);
    expect(await createTeamOrgGate({ env: {} }).isEnabled("studio_v2_team_org", "user_a")).toBe(false);
  });

  it("falls back to PostHog flags and fails closed on an unknown flag", async () => {
    const values = new Map<string, boolean | undefined>([["studio-v2", true], ["studio-v2-team-org", undefined]]);
    const flags = {
      configured: true,
      evaluate: async (flag: string) => values.get(flag),
      onFlagChange: () => () => undefined,
      shutdown: async () => undefined,
    };
    const gate = createTeamOrgGate({ env: {}, flags });
    expect(await gate.isEnabled("studio_v2_team_org", "user_a")).toBe(false);
    values.set("studio-v2-team-org", true);
    expect(await gate.isEnabled("studio_v2_team_org", "user_a")).toBe(true);
  });
});

describe("orgOwnership.blockingOrgs (WS-15 delete-account check)", () => {
  function fakeRepository(entries: Array<{ role: string; others: Array<{ actorId: string; role: string }> }>) {
    return {
      listOrganizationsForActor: async () => entries.map((entry, index) => ({
        organization: { organizationId: `org_2own${String(index).padStart(20, "0")}`, name: `Org ${index}`, lifecycle: "active" },
        membership: { role: entry.role },
      })) as never,
      listMembers: async (organizationId: string) => {
        const index = Number(organizationId.slice(-1));
        return { members: [{ actorId: admin, role: entries[index]!.role }, ...entries[index]!.others] } as never;
      },
    };
  }

  it("blocks only orgs where the actor is the last admin and others remain", async () => {
    const ownership = createOrgOwnership(fakeRepository([
      { role: "org:admin", others: [{ actorId: member, role: "org:member" }] },
      { role: "org:admin", others: [{ actorId: member, role: "org:admin" }] },
      { role: "org:admin", others: [] },
      { role: "org:member", others: [{ actorId: member, role: "org:admin" }] },
    ]));
    const blocking = await ownership.blockingOrgs(admin);
    expect(blocking.map((entry) => entry.name)).toEqual(["Org 0"]);
    expect(blocking[0]!.reason).toBe("last_admin");
  });
});
