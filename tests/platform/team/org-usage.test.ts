import { createHash } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OrgUsageSchema } from "../../../packages/contracts/src/index.js";
import { insertUserMachine, type PlatformDB } from "../../../packages/platform/src/db.js";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { createOrganizationMembershipProjection } from "../../../packages/platform/src/organizations/projection.js";
import { PlatformOrganizationRepository } from "../../../packages/platform/src/organizations/repository.js";
import type { TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { createTeamOrg } from "../../../packages/platform/src/team/wiring.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

/** Spec 2789 R-10 (A4): `usage.orgRoi` = members' settled Matrix AI spend for one month, admins only. */
const org = "org_2acme0000000000000000001";
const rosa = "user_rosa00000000000000000";
const theo = "user_theo00000000000000000";
const ava = "user_ava000000000000000000";
const outsider = "user_out000000000000000000";

describe("org usage (spec 2789 A4, usage.orgRoi)", () => {
  let fixture: TestPlatformDb;
  let db: PlatformDB;
  let kysely: Kysely<TeamOrgDatabase>;
  let projection: ReturnType<typeof createOrganizationMembershipProjection>;
  let actor: string;
  let clock: Date;
  let reservation = 0;
  const machines = new Set<string>();

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db;
    kysely = db.kysely as unknown as Kysely<TeamOrgDatabase>;
    await bootstrapPlatformOrganizationDatabase(kysely);
    clock = new Date("2026-12-15T09:00:00.000Z");
    projection = createOrganizationMembershipProjection({
      repository: new PlatformOrganizationRepository(kysely, { now: () => clock }), now: () => clock,
      upstream: {
        listOrganizationsForActor: async (actorId) => ([rosa, theo, ava].includes(actorId) ? [org] : []),
        listMembers: async () => ({
          organization: { organizationId: org, name: "Acme Studio", slug: "acme", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
          members: [rosa, theo, ava].map((actorId) => ({ membershipId: `m_${actorId}`, actorId, role: actorId === rosa ? "org:admin" : "org:member", sourceUpdatedAt: new Date(1_000) })),
        }),
      },
    });
    await projection.reconcile(org);
    actor = rosa;
    machines.clear();
  });

  afterEach(async () => {
    await projection.shutdown();
    await destroyTestPlatformDb(fixture.db);
  });

  /** One Matrix AI request settled for `owner` at `settledAt` costing `microusd`. */
  async function use(owner: string, microusd: number, settledAt: string, status = "settled") {
    reservation += 1;
    const machine = `machine-${owner.slice(5, 9)}`;
    if (!machines.has(machine)) {
      machines.add(machine);
      await insertUserMachine(db, { machineId: machine, clerkUserId: owner, runtimeSlot: "primary", handle: machine, status: "running", imageVersion: "v1", activationState: "authorized", provisionedAt: "2026-10-01T00:00:00.000Z" });
    }
    await sql`INSERT INTO ai_runtime_credentials (token_id, owner_id, machine_id, runtime_slot, token_hash, audience, scope, issued_at, expires_at)
      VALUES (${`tok-${owner}`}, ${owner}, ${machine}, 'primary', ${createHash("sha256").update(owner).digest("hex")}, 'matrix-funded-relay', 'ai:invoke', '2026-10-01T00:00:00.000Z', '2027-10-01T00:00:00.000Z')
      ON CONFLICT DO NOTHING`.execute(db.executor);
    await sql`INSERT INTO ai_funded_usage_reservations (reservation_id, request_id, payload_hash, authorization_response, token_id, owner_id, machine_id,
      runtime_slot, model_id, reserved_microusd, actual_microusd, period_start, status, created_at, expires_at, settled_at)
      VALUES (${`r${reservation}`}, ${`q${reservation}`}, ${"a".repeat(64)}, '{}', ${`tok-${owner}`}, ${owner}, ${machine}, 'primary', 'model',
        ${Math.max(microusd, 1)}, ${microusd}, '2026-12-01T00:00:00.000Z', ${status}, ${settledAt}, '2027-01-01T00:00:00.000Z', ${status === "settled" ? settledAt : null})`.execute(db.executor);
  }

  async function app() {
    const composition = await createTeamOrg({
      env: { MATRIX_FLAGS: "all" }, db: kysely, now: () => clock,
      organizations: { repository: new PlatformOrganizationRepository(kysely, { now: () => clock }), projection },
      resolveActor: async () => actor,
      resolveMemberProfiles: async (ids) => new Map(ids.map((id) => [id, { displayName: id === theo ? "Theo" : "Ava" }])),
    });
    return (path: string) => composition.routes.request(path);
  }

  it("sums each member's settled spend for the month, most spend first, and leaves out other months, unsettled requests and non-members", async () => {
    await use(theo, 1_250_000, "2026-12-02T10:00:00.000Z");
    await use(theo, 750_000, "2026-12-14T10:00:00.000Z");
    await use(ava, 300_000, "2026-12-03T10:00:00.000Z");
    await use(ava, 900_000, "2026-11-30T23:59:59.000Z");
    await use(ava, 500_000, "2026-12-04T10:00:00.000Z", "in_flight");
    await use(outsider, 9_000_000, "2026-12-05T10:00:00.000Z");
    const call = await app();
    const response = await call(`/api/organizations/${org}/usage?month=2026-12`);
    expect(response.status).toBe(200);
    const usage = OrgUsageSchema.parse(await response.json());
    expect(usage).toMatchObject({ month: "2026-12", totalCents: 230, requests: 3, activePeople: 2, memberCount: 3, includesPersonalUse: true });
    expect(usage.people).toEqual([
      { actorId: theo, name: "Theo", spendCents: 200, requests: 2 },
      { actorId: ava, name: "Ava", spendCents: 30, requests: 1 },
    ]);
  });

  it("says there is no activity instead of zero-valued rows, and defaults to the current month", async () => {
    const call = await app();
    const usage = OrgUsageSchema.parse(await (await call(`/api/organizations/${org}/usage`)).json());
    expect(usage).toMatchObject({ month: "2026-12", totalCents: 0, requests: 0, activePeople: 0, people: [] });
  });

  it("excludes quarantined members and their settled spend from org usage", async () => {
    await use(theo, 1_250_000, "2026-12-02T10:00:00.000Z");
    await use(ava, 300_000, "2026-12-03T10:00:00.000Z");
    const call = await app();
    await new PlatformOrganizationRepository(kysely).setMembershipQuarantine({ organizationId: org, actorId: theo, quarantined: true });

    const response = await call(`/api/organizations/${org}/usage`);
    expect(response.status).toBe(200);
    const usage = OrgUsageSchema.parse(await response.json());
    expect(usage).toMatchObject({ totalCents: 30, requests: 1, activePeople: 1, memberCount: 2 });
    expect(usage.people).toEqual([{ actorId: ava, name: "Ava", spendCents: 30, requests: 1 }]);
  });

  it("is for admins only, and validates the month", async () => {
    const call = await app();
    actor = theo;
    expect((await call(`/api/organizations/${org}/usage`)).status).toBe(403);
    actor = outsider;
    expect((await call(`/api/organizations/${org}/usage`)).status).toBe(404);
    actor = rosa;
    expect((await call(`/api/organizations/${org}/usage?month=2026-13`)).status).toBe(422);
    expect((await call(`/api/organizations/${org}/usage?month=12-2026`)).status).toBe(422);
  });
});
