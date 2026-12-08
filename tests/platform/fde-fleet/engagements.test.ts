import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FdeCustomerListSchema, TeamRosterPageSchema } from "../../../packages/contracts/src/index.js";
import { applyClerkOrganizationEvent } from "../../../packages/platform/src/organizations/commands.js";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { createOrganizationMembershipProjection } from "../../../packages/platform/src/organizations/projection.js";
import { PlatformOrganizationRepository } from "../../../packages/platform/src/organizations/repository.js";
import type { TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { createTeamOrg } from "../../../packages/platform/src/team/wiring.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

const customer = "org_2acme0000000000000000001";
const home = "org_2finna000000000000000001";
const rosa = "user_rosa00000000000000000";
const hamed = "user_hamed0000000000000000";

describe("FDE engagement (spec 2789 D1)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<TeamOrgDatabase>;
  let projection: ReturnType<typeof createOrganizationMembershipProjection>;
  let actor: string;
  let env: NodeJS.ProcessEnv;
  let sent: string[];
  let teamOrg: Awaited<ReturnType<typeof createTeamOrg>>;
  const members: Record<string, string[]> = {};
  const membershipId = (organizationId: string, actorId: string) => `orgmem_${organizationId}_${actorId}`;

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<TeamOrgDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    members[customer] = [rosa];
    members[home] = [hamed];
    const repository = new PlatformOrganizationRepository(db);
    projection = createOrganizationMembershipProjection({
      repository,
      upstream: {
        listOrganizationsForActor: async (actorId) => Object.keys(members).filter((org) => members[org]!.includes(actorId)),
        listMembers: async (organizationId) => ({
          organization: { organizationId, name: organizationId === customer ? "Acme Studio" : "finna.ai", slug: organizationId === customer ? "acme" : "finna", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
          members: members[organizationId]!.map((actorId) => ({ membershipId: membershipId(organizationId, actorId), actorId, role: organizationId === customer && actorId === hamed ? "org:member" : "org:admin", sourceUpdatedAt: new Date(1_000) })),
        }),
      },
    });
    await projection.reconcile(customer);
    await projection.reconcile(home);
    actor = rosa;
    env = { MATRIX_FLAGS: "all" };
    sent = [];
  });

  afterEach(async () => {
    await projection.shutdown();
    await destroyTestPlatformDb(fixture.db);
  });

  async function app() {
    const composition = await createTeamOrg({
      env, db, organizations: { repository: new PlatformOrganizationRepository(db), projection },
      resolveActor: async () => actor,
      resolveMemberProfiles: async (ids) => new Map(ids.map((id) => [id, { displayName: id === hamed ? "Hamed" : "Rosa Martin" }])),
      inviteUpstream: { createInvitation: async ({ redirectUrl }) => { sent.push(redirectUrl); return { invitationId: `orginv_${sent.length}` }; }, revokeInvitation: async () => undefined },
      joinUpstream: {
        createMembership: vi.fn(async (organizationId: string, actorId: string, role: string) => {
          expect(role).toBe("org:member");
          const created = !members[organizationId]!.includes(actorId);
          if (created) members[organizationId]!.push(actorId);
          return { created, membershipId: membershipId(organizationId, actorId) };
        }),
        removeMembership: async (organizationId: string, actorId: string) => {
          members[organizationId] = members[organizationId]!.filter((member) => member !== actorId);
        },
        getMembership: async (organizationId: string, actorId: string) => (members[organizationId]!.includes(actorId)
          ? { membershipId: membershipId(organizationId, actorId), createdAt: new Date() } : null),
        listVerifiedEmails: async () => ["hamed@finna.test"],
      },
    });
    teamOrg = composition;
    return (method: string, path: string, body?: unknown) => composition.routes.request(path, {
      method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    });
  }

  it("an FDE invite joins as a member, labels them with their home org and lists the customer in their switcher", async () => {
    const call = await app();
    const invited = await call("POST", `/api/organizations/${customer}/invites`, { emailAddresses: ["hamed@finna.test"], role: "org:admin", kind: "fde" });
    expect(invited.status).toBe(201);
    const code = sent.at(-1)!.split("/").pop()!;
    actor = hamed;
    expect((await (await call("POST", "/api/join/accept", { code })).json()).status).toBe("joined");
    // A replayed accept changes nothing.
    expect((await (await call("POST", "/api/join/accept", { code })).json()).status).toBe("joined");
    const customers = FdeCustomerListSchema.parse(await (await call("GET", "/api/fde/customers")).json());
    expect(customers.customers).toEqual([{ organizationId: customer, organizationName: "Acme Studio", state: "active", homeOrganizationName: "finna.ai", homeOrganizationId: home, computerCount: 0 }]);
    actor = rosa;
    const roster = TeamRosterPageSchema.parse(await (await call("GET", `/api/organizations/${customer}/team`)).json());
    expect(roster.members.find((member) => member.actorId === hamed)).toMatchObject({ role: "org:member", fde: { homeOrganizationName: "finna.ai" } });
    expect(roster.members.find((member) => member.actorId === rosa)?.fde).toBeUndefined();
  });

  it("starts the engagement when Clerk's own invitation made the FDE a member before Matrix saw the join", async () => {
    const call = await app();
    expect((await call("POST", `/api/organizations/${customer}/invites`, { emailAddresses: ["hamed@finna.test"], role: "org:member", kind: "fde" })).status).toBe(201);
    const code = sent.at(-1)!.split("/").pop()!;
    // The FDE accepted Clerk's email: the membership exists and the projection shows it, with no Matrix join yet.
    members[customer]!.push(hamed);
    await projection.reconcile(customer);
    actor = hamed;
    expect((await (await call("POST", "/api/join/accept", { code })).json()).status).toBe("joined");
    const customers = FdeCustomerListSchema.parse(await (await call("GET", "/api/fde/customers")).json());
    expect(customers.customers).toEqual([{ organizationId: customer, organizationName: "Acme Studio", state: "active", homeOrganizationName: "finna.ai", homeOrganizationId: home, computerCount: 0 }]);
  });

  it("starts the engagement in Clerk's membership webhook, when that settles the FDE invite before any join page is opened", async () => {
    const call = await app();
    expect((await call("POST", `/api/organizations/${customer}/invites`, { emailAddresses: ["hamed@finna.test"], role: "org:member", kind: "fde" })).status).toBe(201);
    // The FDE accepted Clerk's email; Clerk reports the new membership, projected the way the webhook route projects it.
    members[customer]!.push(hamed);
    const event = {
      eventId: "evt_fde_join", type: "organizationMembership.created" as const, occurredAt: new Date(2_000),
      organization: { organizationId: customer, name: "Acme Studio", slug: "acme", aiSubmission: "members" as const, sourceUpdatedAt: new Date(1_000) },
      membership: { membershipId: membershipId(customer, hamed), actorId: hamed, role: "org:member" as const, sourceUpdatedAt: new Date(2_000) },
    };
    await applyClerkOrganizationEvent(new PlatformOrganizationRepository(db), event, { hook: teamOrg.membershipHook! });
    // A redelivered webhook changes nothing.
    await applyClerkOrganizationEvent(new PlatformOrganizationRepository(db), event, { hook: teamOrg.membershipHook! });
    expect(await db.selectFrom("organization_invite_redemptions").select(["actor_id", "state"]).execute()).toEqual([{ actor_id: hamed, state: "joined" }]);
    actor = hamed;
    const customers = FdeCustomerListSchema.parse(await (await call("GET", "/api/fde/customers")).json());
    expect(customers.customers).toEqual([{ organizationId: customer, organizationName: "Acme Studio", state: "active", homeOrganizationName: "finna.ai", homeOrganizationId: home, computerCount: 0 }]);
  });

  it("uses only unquarantined memberships for FDE home and customer listings", async () => {
    const call = await app();
    const repository = new PlatformOrganizationRepository(db);
    await repository.setMembershipQuarantine({ organizationId: home, actorId: hamed, quarantined: true });
    expect((await call("POST", `/api/organizations/${customer}/invites`, { emailAddresses: ["hamed@finna.test"], role: "org:member", kind: "fde" })).status).toBe(201);
    const code = sent.at(-1)!.split("/").pop()!;
    actor = hamed;
    expect((await (await call("POST", "/api/join/accept", { code })).json()).status).toBe("joined");
    const list = async () => FdeCustomerListSchema.parse(await (await call("GET", "/api/fde/customers")).json()).customers;
    expect(await list()).toEqual([{ organizationId: customer, organizationName: "Acme Studio", state: "active", computerCount: 0 }]);

    await repository.setMembershipQuarantine({ organizationId: customer, actorId: hamed, quarantined: true });
    expect(await list()).toEqual([]);
  });

  it("leaves an FDE invite pending when Clerk reports a quarantined membership", async () => {
    const call = await app();
    expect((await call("POST", `/api/organizations/${customer}/invites`, { emailAddresses: ["hamed@finna.test"], role: "org:member", kind: "fde" })).status).toBe(201);
    const repository = new PlatformOrganizationRepository(db);
    members[customer]!.push(hamed);
    await projection.reconcile(customer);
    await repository.setMembershipQuarantine({ organizationId: customer, actorId: hamed, quarantined: true });

    await applyClerkOrganizationEvent(repository, {
      eventId: "evt_quarantined_fde_join", type: "organizationMembership.created", occurredAt: new Date(2_000),
      organization: { organizationId: customer, name: "Acme Studio", slug: "acme", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
      membership: { membershipId: membershipId(customer, hamed), actorId: hamed, role: "org:member", sourceUpdatedAt: new Date(2_000) },
    }, { hook: teamOrg.membershipHook! });

    expect(await db.selectFrom("organization_invites").select(["state", "use_count"]).execute()).toEqual([{ state: "pending", use_count: 0 }]);
    expect(await db.selectFrom("organization_invite_redemptions").select("actor_id").execute()).toEqual([]);
    actor = hamed;
    expect((await (await call("POST", "/api/join/accept", { code: sent.at(-1)!.split("/").pop()! })).json()).status).toBe("pending");
  });

  it("answers 503 for FDE invites and the customer list while fde_fleets is off", async () => {
    env = { MATRIX_FLAGS: "all,-fde_fleets" };
    const call = await app();
    expect((await call("POST", `/api/organizations/${customer}/invites`, { emailAddresses: ["hamed@finna.test"], role: "org:member", kind: "fde" })).status).toBe(503);
    expect((await call("POST", `/api/organizations/${customer}/invites`, { emailAddresses: ["leo@acme.test"], role: "org:member" })).status).toBe(201);
    actor = hamed;
    expect((await call("GET", "/api/fde/customers")).status).toBe(503);
  });
});
