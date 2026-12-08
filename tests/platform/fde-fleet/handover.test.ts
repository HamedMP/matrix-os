import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HandoverPreviewSchema, HandoverSchema } from "../../../packages/contracts/src/index.js";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { createOrganizationMembershipProjection } from "../../../packages/platform/src/organizations/projection.js";
import { PlatformOrganizationRepository } from "../../../packages/platform/src/organizations/repository.js";
import type { TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { createTeamOrg } from "../../../packages/platform/src/team/wiring.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

/** Spec 2789 R-47, layer D6: hand an FDE's computers, templates and integrations to a customer admin. */
const customer = "org_2acme0000000000000000001";
const home = "org_2finna000000000000000001";
const rosa = "user_rosa00000000000000000";
const mona = "user_mona00000000000000000";
const theo = "user_theo00000000000000000";
const hamed = "user_hamed0000000000000000";
const DAY = 24 * 60 * 60_000;

describe("FDE handover (spec 2789 D6)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<TeamOrgDatabase>;
  let raw: Kysely<Record<string, never>>;
  let projection: ReturnType<typeof createOrganizationMembershipProjection>;
  let clock: Date;
  let actor: string;
  let stepUp: boolean;
  let integrations: { transfer: ReturnType<typeof vi.fn> } | undefined;
  const roles: Record<string, Record<string, string>> = {
    [customer]: { [rosa]: "org:admin", [mona]: "org:admin", [theo]: "org:member", [hamed]: "org:member" },
    [home]: { [hamed]: "org:admin", [mona]: "org:member" },
  };

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<TeamOrgDatabase>;
    raw = db as unknown as Kysely<Record<string, never>>;
    await bootstrapPlatformOrganizationDatabase(db);
    clock = new Date("2026-12-08T06:00:00.000Z");
    projection = createOrganizationMembershipProjection({
      repository: new PlatformOrganizationRepository(db, { now: () => clock }), now: () => clock,
      upstream: {
        listOrganizationsForActor: async (actorId) => Object.keys(roles).filter((org) => roles[org]![actorId]),
        listMembers: async (organizationId) => ({
          organization: { organizationId, name: organizationId === customer ? "Acme Studio" : "finna.ai", slug: organizationId === customer ? "acme" : "finna", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
          members: Object.entries(roles[organizationId]!).map(([actorId, role]) => ({ membershipId: `m_${organizationId}_${actorId}`, actorId, role, sourceUpdatedAt: new Date(1_000) })),
        }),
      },
    });
    await projection.reconcile(customer);
    await projection.reconcile(home);
    actor = hamed;
    stepUp = true;
    integrations = undefined;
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
      resolveStepUp: async () => stepUp,
      resolveMemberProfiles: async (ids) => new Map(ids.map((id) => [id, { displayName: id === rosa ? "Rosa Martin" : id }])),
      ...(integrations ? { handoverIntegrations: integrations } : {}),
    });
    for (const fde of [hamed, mona]) {
      await raw.insertInto("organization_fde_engagements" as never)
        .values({ organization_id: customer, fde_actor_id: fde, home_organization_id: home, state: "active" } as never)
        .onConflict((conflict) => conflict.doNothing()).execute();
    }
    const call = (method: string, path: string, payload?: unknown) => composition.routes.request(path, {
      method, ...(payload === undefined ? {} : { body: JSON.stringify(payload), headers: { "content-type": "application/json" } }),
    });
    return { call, composition };
  }

  /** One template from the FDE's home org, used by one batch in the customer org: one item held by the FDE, one by Theo. */
  async function seedFleet() {
    const templateId = randomUUID();
    const batchId = randomUUID();
    await sql`INSERT INTO fleet_templates (template_id, owner_organization_id, name, body, created_by) VALUES (${templateId}, ${home}, 'Acme support desk', '{"apps":[]}'::jsonb, ${hamed})`.execute(db);
    await sql`INSERT INTO fleet_batches (batch_id, organization_id, template_id, template_revision, quote_digest, state, total, idempotency_key, created_by)
      VALUES (${batchId}, ${customer}, ${templateId}, 1, ${"a".repeat(64)}, 'completed', 2, ${randomUUID()}, ${hamed})`.execute(db);
    await sql`INSERT INTO fleet_batch_items (batch_id, ordinal, assigned_actor_id, state) VALUES (${batchId}, 0, ${hamed}, 'queued'), (${batchId}, 1, ${theo}, 'queued')`.execute(db);
    return { templateId, batchId };
  }

  const input = (overrides: Record<string, unknown> = {}) => ({ toActorId: rosa, keepReadonly: true, confirmName: "Acme Studio", idempotencyKey: randomUUID(), ...overrides });
  const engagementState = async (fde = hamed) => (await sql<{ state: string; readonly_until: Date | null }>`SELECT state, readonly_until FROM organization_fde_engagements WHERE organization_id = ${customer} AND fde_actor_id = ${fde}`.execute(db)).rows[0]!;
  const copies = async () => Number((await sql<{ n: string }>`SELECT count(*)::text AS n FROM fleet_templates WHERE owner_organization_id = ${customer} AND deleted_at IS NULL`.execute(db)).rows[0]!.n);

  it("previews who can take over and what moves", async () => {
    const { call } = await app();
    await seedFleet();
    const preview = HandoverPreviewSchema.parse(await (await call("GET", `/api/organizations/${customer}/handover`)).json());
    expect(preview).toEqual({ organizationName: "Acme Studio", candidates: [{ actorId: rosa, name: "Rosa Martin" }], computers: 1, templates: 1, blockedReason: null, latest: null });
  });

  it("moves the FDE's computers and templates to the new owner, then keeps read-only access for 30 days", async () => {
    const { call, composition } = await app();
    const { batchId } = await seedFleet();
    const response = await call("POST", `/api/organizations/${customer}/handover`, input());
    expect(response.status).toBe(200);
    const handover = HandoverSchema.parse(await response.json());
    expect(handover).toMatchObject({ state: "completed", toActorId: rosa, toName: "Rosa Martin", keepReadonly: true, readonlyUntil: new Date(clock.getTime() + 30 * DAY).toISOString() });
    expect(handover.steps).toEqual([
      { step: "computers", state: "done", count: 1 },
      { step: "templates", state: "done", count: 1 },
      { step: "integrations", state: "done", count: 0, notTracked: true },
      { step: "engagement", state: "done" },
    ]);
    const items = (await sql<{ assigned_actor_id: string }>`SELECT assigned_actor_id FROM fleet_batch_items WHERE batch_id = ${batchId} ORDER BY ordinal`.execute(db)).rows;
    expect(items.map((row) => row.assigned_actor_id)).toEqual([rosa, theo]);
    expect(await copies()).toBe(1);
    expect((await engagementState()).state).toBe("readonly");
    const audit = await sql<{ action: string; actor_id: string }>`SELECT action, actor_id FROM organization_audit WHERE organization_id = ${customer} ORDER BY entry_id`.execute(db);
    expect(audit.rows).toEqual([{ action: "fleet.handover.completed", actor_id: hamed }]);

    // Read-only: the fleet is visible, nothing can be provisioned.
    expect((await call("GET", `/api/organizations/${customer}/fleet`)).status).toBe(200);
    expect((await call("POST", `/api/organizations/${customer}/fleet/quotes`, { templateId: randomUUID(), count: 3, region: "region_fsn1", plan: "matrix_starter" })).status).toBe(403);
    // After 30 days the access ends, even before the sweep runs; the sweep then records it.
    clock = new Date(clock.getTime() + 30 * DAY + 1_000);
    expect((await call("GET", `/api/organizations/${customer}/fleet`)).status).toBe(403);
    expect(await composition.handovers!.endExpiredReadonly()).toBe(1);
    expect((await engagementState()).state).toBe("ended");
  });

  it("changes nothing when the same handover is sent again", async () => {
    const { call } = await app();
    await seedFleet();
    const body = input({ keepReadonly: false });
    const first = HandoverSchema.parse(await (await call("POST", `/api/organizations/${customer}/handover`, body)).json());
    const second = await call("POST", `/api/organizations/${customer}/handover`, body);
    expect(second.status).toBe(200);
    expect(HandoverSchema.parse(await second.json()).handoverId).toBe(first.handoverId);
    expect(await copies()).toBe(1);
    expect((await engagementState()).state).toBe("ended");
  });

  it("resumes at the first unfinished step after a failure, without repeating the finished ones", async () => {
    integrations = { transfer: vi.fn().mockRejectedValueOnce(new Error("connector host down")).mockResolvedValue(2) };
    const { call, composition } = await app();
    await seedFleet();
    expect((await call("POST", `/api/organizations/${customer}/handover`, input())).status).toBe(503);
    const stalled = HandoverPreviewSchema.parse(await (await call("GET", `/api/organizations/${customer}/handover`)).json()).latest!;
    expect(stalled.state).toBe("executing");
    expect(stalled.steps.map((step) => step.state)).toEqual(["done", "done", "failed", "pending"]);
    expect((await engagementState()).state).toBe("active");

    clock = new Date(clock.getTime() + 3 * 60_000);
    expect(await composition.handovers!.resumeStalled()).toBe(1);
    const done = HandoverPreviewSchema.parse(await (await call("GET", `/api/organizations/${customer}/handover`)).json()).latest!;
    expect(done.state).toBe("completed");
    expect(done.steps[2]).toEqual({ step: "integrations", state: "done", count: 2 });
    expect(integrations.transfer).toHaveBeenCalledTimes(2);
    expect(integrations.transfer.mock.calls[0]![0].idempotencyKey).toBe(integrations.transfer.mock.calls[1]![0].idempotencyKey);
    expect(await copies()).toBe(1);
  });

  it("only hands over to a customer admin who is not an FDE here", async () => {
    const { call } = await app();
    await seedFleet();
    for (const toActorId of [theo, mona]) {
      const response = await call("POST", `/api/organizations/${customer}/handover`, input({ toActorId }));
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ error: "The new owner must be an admin of this organization" });
    }
    expect((await engagementState()).state).toBe("active");
  });

  it("omits a quarantined customer admin from handover candidates and rejects the transfer", async () => {
    const { call } = await app();
    await seedFleet();
    await new PlatformOrganizationRepository(db).setMembershipQuarantine({ organizationId: customer, actorId: rosa, quarantined: true });

    const preview = HandoverPreviewSchema.parse(await (await call("GET", `/api/organizations/${customer}/handover`)).json());
    expect(preview).toMatchObject({ candidates: [], blockedReason: "Invite a customer admin first" });
    const response = await call("POST", `/api/organizations/${customer}/handover`, input());
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "The new owner must be an admin of this organization" });
    expect((await engagementState()).state).toBe("active");
  });

  it("needs a fresh sign-in and the typed organization name", async () => {
    const { call } = await app();
    await seedFleet();
    stepUp = false;
    const stale = await call("POST", `/api/organizations/${customer}/handover`, input());
    expect(stale.status).toBe(403);
    expect(await stale.json()).toEqual({ error: "Sign in again to hand over" });
    stepUp = true;
    const typo = await call("POST", `/api/organizations/${customer}/handover`, input({ confirmName: "Acme" }));
    expect(typo.status).toBe(422);
    expect(await typo.json()).toEqual({ error: "Type the organization name to confirm" });
    expect(await copies()).toBe(0);
  });

  it("is only for an active FDE, and waits until billing is back with the customer", async () => {
    const { call } = await app();
    await seedFleet();
    actor = rosa;
    expect((await call("POST", `/api/organizations/${customer}/handover`, input())).status).toBe(403);
    actor = hamed;
    await sql`INSERT INTO organization_payers (organization_id, payer_kind, payer_organization_id) VALUES (${customer}, 'fde_org', ${home})`.execute(db);
    const blocked = await call("POST", `/api/organizations/${customer}/handover`, input());
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toEqual({ error: "Move billing to the customer first" });
    expect(HandoverPreviewSchema.parse(await (await call("GET", `/api/organizations/${customer}/handover`)).json()).blockedReason).toBe("Move billing to the customer first");
  });

  it("rejects malformed input at the route boundary", async () => {
    const { call } = await app();
    expect((await call("POST", `/api/organizations/${customer}/handover`, { ...input(), idempotencyKey: "nope" })).status).toBe(422);
    expect((await call("POST", `/api/organizations/${customer}/handover`, { ...input(), extra: 1 })).status).toBe(422);
  });

  it("never offers a former FDE as the new owner, even one who is an admin", async () => {
    const { call } = await app();
    await sql`UPDATE organization_fde_engagements SET state = 'ended' WHERE organization_id = ${customer} AND fde_actor_id = ${mona}`.execute(db);
    const preview = HandoverPreviewSchema.parse(await (await call("GET", `/api/organizations/${customer}/handover`)).json());
    expect(preview.candidates.map((candidate) => candidate.actorId)).toEqual([rosa]);
    const response = await call("POST", `/api/organizations/${customer}/handover`, input({ toActorId: mona }));
    expect(response.status).toBe(422);
  });
});
