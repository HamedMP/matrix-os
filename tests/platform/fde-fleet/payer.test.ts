import { type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrganizationPayerSchema } from "../../../packages/contracts/src/index.js";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { createOrganizationMembershipProjection } from "../../../packages/platform/src/organizations/projection.js";
import { PlatformOrganizationRepository } from "../../../packages/platform/src/organizations/repository.js";
import type { OrganizationPayerBilling } from "../../../packages/platform/src/fde-fleet/payer.js";
import type { TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { createTeamOrg } from "../../../packages/platform/src/team/wiring.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

/**
 * Spec 2789 R-46, layer D5: a payer change needs a customer admin who is not an FDE on the org.
 * Runs on PGlite, and on real Postgres when MATRIX_TEST_POSTGRES_URL is set (concurrent decide).
 */
const customer = "org_2acme0000000000000000001";
const fdeOnly = "org_2fdeonly00000000000000001";
const home = "org_2finna000000000000000001";
const rosa = "user_rosa00000000000000000";
const mona = "user_mona00000000000000000";
const theo = "user_theo00000000000000000";
const hamed = "user_hamed0000000000000000";
const DAY = 24 * 60 * 60_000;

describe("per-customer payer (spec 2789 D5)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<TeamOrgDatabase>;
  let projection: ReturnType<typeof createOrganizationMembershipProjection>;
  let clock: Date;
  let actor: string;
  let billing: { setOrganizationPayer: ReturnType<typeof vi.fn> };
  const roles: Record<string, Record<string, string>> = {
    // Mona is an admin here and also an FDE on this org: she may not decide.
    [customer]: { [rosa]: "org:admin", [mona]: "org:admin", [theo]: "org:member", [hamed]: "org:member" },
    // The only admin of this org is an FDE: no customer admin exists.
    [fdeOnly]: { [mona]: "org:admin", [hamed]: "org:member" },
    [home]: { [hamed]: "org:admin", [mona]: "org:member" },
  };
  const names: Record<string, string> = { [customer]: "Acme Studio", [fdeOnly]: "Beta Labs", [home]: "finna.ai" };

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<TeamOrgDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    clock = new Date("2026-12-08T05:00:00.000Z");
    projection = createOrganizationMembershipProjection({
      repository: new PlatformOrganizationRepository(db, { now: () => clock }), now: () => clock,
      upstream: {
        listOrganizationsForActor: async (actorId) => Object.keys(roles).filter((org) => roles[org]![actorId]),
        listMembers: async (organizationId) => ({
          organization: { organizationId, name: names[organizationId]!, slug: organizationId.slice(5, 12), aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
          members: Object.entries(roles[organizationId]!).map(([actorId, role]) => ({ membershipId: `m_${organizationId}_${actorId}`, actorId, role, sourceUpdatedAt: new Date(1_000) })),
        }),
      },
    });
    for (const org of Object.keys(roles)) await projection.reconcile(org);
    billing = { setOrganizationPayer: vi.fn(async () => undefined) };
    actor = hamed;
  });

  afterEach(async () => {
    await projection.shutdown();
    await destroyTestPlatformDb(fixture.db);
  });

  async function app(options: { billing?: OrganizationPayerBilling | null } = {}) {
    const composition = await createTeamOrg({
      env: { MATRIX_FLAGS: "all" }, db, now: () => clock,
      organizations: { repository: new PlatformOrganizationRepository(db, { now: () => clock }), projection },
      resolveActor: async () => actor,
      ...(options.billing === null ? {} : { payerBilling: options.billing ?? billing }),
    });
    for (const [organizationId, fde] of [[customer, hamed], [customer, mona], [fdeOnly, mona]] as const) {
      await (db as unknown as Kysely<Record<string, never>>).insertInto("organization_fde_engagements" as never)
        .values({ organization_id: organizationId, fde_actor_id: fde, home_organization_id: home, state: "active" } as never)
        .onConflict((conflict) => conflict.doNothing()).execute();
    }
    return (method: string, path: string, payload?: unknown) => composition.routes.request(path, {
      method, ...(payload === undefined ? {} : { body: JSON.stringify(payload), headers: { "content-type": "application/json" } }),
    });
  }

  async function read(call: Awaited<ReturnType<typeof app>>, organizationId = customer) {
    const response = await call("GET", `/api/organizations/${organizationId}/payer`);
    expect(response.status).toBe(200);
    return OrganizationPayerSchema.parse(await response.json());
  }

  async function auditActions() {
    return (await db.selectFrom("organization_audit").select("action").where("organization_id", "=", customer).orderBy("entry_id").execute()).map((row) => row.action);
  }

  it("keeps an FDE's request pending until a customer admin approves it, then bills the FDE org", async () => {
    const call = await app();
    const before = await read(call);
    expect(before).toMatchObject({ payer: { kind: "customer", label: "Acme Studio pays" }, pending: null, canRequest: true, canDecide: false });

    expect((await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision: before.revision })).status).toBe(202);
    const waiting = await read(call);
    expect(waiting.payer.kind).toBe("customer");
    expect(waiting.pending).toMatchObject({ kind: "fde_org", payerOrganizationId: home, label: "finna.ai pays and re-bills" });
    expect(billing.setOrganizationPayer).not.toHaveBeenCalled();

    actor = rosa;
    expect((await read(call)).canDecide).toBe(true);
    expect((await call("POST", `/api/organizations/${customer}/payer/decide`, { decision: "approve", revision: waiting.revision })).status).toBe(200);
    expect(billing.setOrganizationPayer).toHaveBeenCalledTimes(1);
    expect(billing.setOrganizationPayer.mock.calls[0]![0]).toMatchObject({ organizationId: customer, payer: { kind: "fde_org", payerOrganizationId: home } });
    expect(await read(call)).toMatchObject({ payer: { kind: "fde_org", payerOrganizationId: home }, pending: null });
    expect(await auditActions()).toEqual(["fleet.payer.requested", "fleet.payer.approved"]);
  });

  it("never lets an FDE decide, even one who is also an org admin, and hides the payer from plain members", async () => {
    const call = await app();
    const { revision } = await read(call);
    await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision });
    const pending = await read(call);
    for (const fde of [hamed, mona]) {
      actor = fde;
      expect((await call("POST", `/api/organizations/${customer}/payer/decide`, { decision: "approve", revision: pending.revision })).status).toBe(403);
    }
    actor = theo;
    expect((await call("GET", `/api/organizations/${customer}/payer`)).status).toBe(403);
    expect(billing.setOrganizationPayer).not.toHaveBeenCalled();
  });

  it("gives one winner to two admins deciding at once", async () => {
    const call = await app();
    await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision: (await read(call)).revision });
    const { revision } = await read(call);
    actor = rosa;
    const statuses = (await Promise.all([
      call("POST", `/api/organizations/${customer}/payer/decide`, { decision: "approve", revision }),
      call("POST", `/api/organizations/${customer}/payer/decide`, { decision: "deny", revision }),
    ])).map((response) => response.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(billing.setOrganizationPayer.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("lets a pending request lapse after 7 days", async () => {
    const call = await app();
    await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision: (await read(call)).revision });
    const { revision } = await read(call);
    clock = new Date(clock.getTime() + 7 * DAY + 1_000);
    actor = rosa;
    expect((await read(call)).pending).toBeNull();
    expect((await call("POST", `/api/organizations/${customer}/payer/decide`, { decision: "approve", revision })).status).toBe(409);
    expect(billing.setOrganizationPayer).not.toHaveBeenCalled();
  });

  /** An approval whose billing call stays open until `finish()`: the claim is written, the process has not come back. */
  async function approveAndStall(call: Awaited<ReturnType<typeof app>>) {
    let finish!: () => void;
    billing.setOrganizationPayer.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = () => resolve(); }));
    const response = call("POST", `/api/organizations/${customer}/payer/decide`, { decision: "approve", revision: (await read(call)).revision });
    await vi.waitFor(() => expect(billing.setOrganizationPayer).toHaveBeenCalledTimes(1));
    return { response, finish };
  }

  // PayerBilling.tla NoDeadPayerRequest: a claim abandoned past the request's 7 days must not block the org for good.
  it("lets a new request replace a claim abandoned past its 7 days, and applies nothing for the late approver", async () => {
    const call = await app();
    await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision: (await read(call)).revision });
    actor = rosa;
    const stalled = await approveAndStall(call);
    expect((await read(call)).pending?.kind).toBe("fde_org"); // being applied: still shown

    clock = new Date(clock.getTime() + 7 * DAY + 1_000); // past the 7 days and the claim's lease
    const abandoned = await read(call);
    expect(abandoned.pending).toBeNull();
    expect((await call("POST", `/api/organizations/${customer}/payer/decide`, { decision: "approve", revision: abandoned.revision })).status).toBe(409);
    actor = hamed;
    expect((await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision: abandoned.revision })).status).toBe(202);
    const replaced = await read(call);
    expect(replaced.pending).toMatchObject({ kind: "fde_org", expiresAt: new Date(clock.getTime() + 7 * DAY).toISOString() });

    // The first approver's billing call returns only now: its claim is gone, so nothing is applied.
    stalled.finish();
    const late = await stalled.response;
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({ error: "Changed elsewhere" });
    expect(await read(call)).toMatchObject({ payer: { kind: "customer" }, pending: { kind: "fde_org" }, revision: replaced.revision });
    expect(await auditActions()).toEqual(["fleet.payer.requested", "fleet.payer.requested"]);
  });

  it("keeps a claim that is past its 7 days while its lease is still running", async () => {
    const call = await app();
    await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision: (await read(call)).revision });
    clock = new Date(clock.getTime() + 7 * DAY - 60_000);
    actor = rosa;
    const stalled = await approveAndStall(call);
    clock = new Date(clock.getTime() + 2 * 60_000); // the 7 days have passed, the 5-minute lease has not
    const held = await read(call);
    expect(held.pending?.kind).toBe("fde_org");
    actor = hamed;
    expect((await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision: held.revision })).status).toBe(409);
    stalled.finish();
    expect((await stalled.response).status).toBe(200);
    expect(await read(call)).toMatchObject({ payer: { kind: "fde_org" }, pending: null });
  });

  it("tells a slow approver that nothing was applied when another approval took over its lapsed claim", async () => {
    const call = await app();
    await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision: (await read(call)).revision });
    actor = rosa;
    const stalled = await approveAndStall(call);
    clock = new Date(clock.getTime() + 6 * 60_000); // the lease lapsed; the request is still live
    expect((await call("POST", `/api/organizations/${customer}/payer/decide`, { decision: "approve", revision: (await read(call)).revision })).status).toBe(200);
    const applied = await read(call);
    expect(applied).toMatchObject({ payer: { kind: "fde_org", payerOrganizationId: home }, pending: null });

    stalled.finish();
    const late = await stalled.response;
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({ error: "Changed elsewhere" });
    expect((await read(call)).revision).toBe(applied.revision);
    expect(await auditActions()).toEqual(["fleet.payer.requested", "fleet.payer.approved"]); // applied once
    const keys = billing.setOrganizationPayer.mock.calls.map((args) => (args[0] as { idempotencyKey: string }).idempotencyKey);
    expect(new Set(keys).size).toBe(2);
  });

  it("refuses a request in an org with no customer admin instead of leaving it pending", async () => {
    const call = await app();
    actor = mona;
    const { revision } = await read(call, fdeOnly);
    const response = await call("POST", `/api/organizations/${fdeOnly}/payer`, { kind: "fde_org", revision });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Invite a customer admin first" });
    expect((await read(call, fdeOnly)).pending).toBeNull();
  });

  it("refuses a payer request when the only customer admin is quarantined", async () => {
    const call = await app();
    const { revision } = await read(call);
    await new PlatformOrganizationRepository(db).setMembershipQuarantine({ organizationId: customer, actorId: rosa, quarantined: true });

    const response = await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Invite a customer admin first" });
    expect((await read(call)).pending).toBeNull();
    expect(billing.setOrganizationPayer).not.toHaveBeenCalled();
  });

  it("keeps the request decidable when billing fails, and answers unavailable when billing is not wired", async () => {
    billing.setOrganizationPayer.mockRejectedValueOnce(new Error("stripe 500"));
    const call = await app();
    await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision: (await read(call)).revision });
    actor = rosa;
    const first = await read(call);
    expect((await call("POST", `/api/organizations/${customer}/payer/decide`, { decision: "approve", revision: first.revision })).status).toBe(503);
    const retry = await read(call);
    expect(retry.payer.kind).toBe("customer");
    expect(retry.pending?.kind).toBe("fde_org");
    expect((await call("POST", `/api/organizations/${customer}/payer/decide`, { decision: "approve", revision: retry.revision })).status).toBe(200);
    expect(billing.setOrganizationPayer).toHaveBeenCalledTimes(2);

    const unwired = await app({ billing: null });
    expect((await read(unwired)).billingAvailable).toBe(false);
    actor = hamed;
    expect((await unwired("POST", `/api/organizations/${customer}/payer`, { kind: "customer", revision: (await read(unwired)).revision })).status).toBe(202);
    actor = rosa;
    expect((await unwired("POST", `/api/organizations/${customer}/payer/decide`, { decision: "approve", revision: (await read(unwired)).revision })).status).toBe(503);
  });

  it("applies a customer admin's own change through billing without a second approval", async () => {
    const call = await app();
    actor = rosa;
    const response = await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision: (await read(call)).revision });
    expect(response.status).toBe(200);
    expect(await read(call)).toMatchObject({ payer: { kind: "fde_org", payerOrganizationId: home }, pending: null });
    expect(billing.setOrganizationPayer).toHaveBeenCalledTimes(1);
    expect(await auditActions()).toEqual(["fleet.payer.changed"]);
  });

  it("rejects malformed bodies at the route boundary", async () => {
    const call = await app();
    expect((await call("POST", `/api/organizations/${customer}/payer`, { kind: "someone_else", revision: 1 })).status).toBe(422);
    expect((await call("POST", `/api/organizations/${customer}/payer/decide`, { decision: "approve" })).status).toBe(422);
    expect((await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision: 1, extra: true })).status).toBe(422);
  });

  it("refuses a decision from an admin Clerk has just demoted", async () => {
    const call = await app();
    await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision: (await read(call)).revision });
    actor = rosa;
    const { revision } = await read(call);
    roles[customer]![rosa] = "org:member";
    try {
      expect((await call("POST", `/api/organizations/${customer}/payer/decide`, { decision: "approve", revision })).status).toBe(403);
    } finally {
      roles[customer]![rosa] = "org:admin";
    }
    expect(billing.setOrganizationPayer).not.toHaveBeenCalled();
  });

  it("says so when the requested payer is already the payer", async () => {
    const call = await app();
    const response = await call("POST", `/api/organizations/${customer}/payer`, { kind: "customer", revision: (await read(call)).revision });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Already the payer" });
  });
});
