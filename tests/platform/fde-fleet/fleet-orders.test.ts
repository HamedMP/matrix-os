import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FleetBatchSchema, FleetQuoteSchema, FleetTemplateSchema, FleetViewSchema } from "../../../packages/contracts/src/index.js";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { createOrganizationMembershipProjection } from "../../../packages/platform/src/organizations/projection.js";
import { PlatformOrganizationRepository } from "../../../packages/platform/src/organizations/repository.js";
import type { TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { createTeamOrg } from "../../../packages/platform/src/team/wiring.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

const customer = "org_2acme0000000000000000001";
const home = "org_2finna000000000000000001";
const rosa = "user_rosa00000000000000000";
const theo = "user_theo00000000000000000";
const hamed = "user_hamed0000000000000000";

const body = {
  apps: ["mail", "files", "crm"], agents: ["claude", "codex"], skills: ["support-triage"], integrations: ["slack"],
  policies: { askBeforeCommands: true, noExternalSharing: true, aiBudgetPerPersonUsd: 40 },
};

describe("fleet templates, quotes and batches (spec 2789 D2, D3)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<TeamOrgDatabase>;
  let projection: ReturnType<typeof createOrganizationMembershipProjection>;
  let clock: Date;
  let actor: string;
  const roles: Record<string, Record<string, string>> = {
    [customer]: { [rosa]: "org:admin", [theo]: "org:member", [hamed]: "org:member" },
    [home]: { [hamed]: "org:admin" },
  };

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
          organization: { organizationId, name: organizationId === customer ? "Acme Studio" : "finna.ai", slug: organizationId === customer ? "acme" : "finna", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
          members: Object.entries(roles[organizationId]!).map(([actorId, role]) => ({ membershipId: `m_${organizationId}_${actorId}`, actorId, role, sourceUpdatedAt: new Date(1_000) })),
        }),
      },
    });
    await projection.reconcile(customer);
    await projection.reconcile(home);
    actor = hamed;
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
    });
    await (db as unknown as Kysely<Record<string, never>>).insertInto("organization_fde_engagements" as never)
      .values({ organization_id: customer, fde_actor_id: hamed, home_organization_id: home, state: "active" } as never)
      .onConflict((conflict) => conflict.doNothing()).execute();
    return (method: string, path: string, payload?: unknown) => composition.routes.request(path, {
      method, ...(payload === undefined ? {} : { body: JSON.stringify(payload), headers: { "content-type": "application/json" } }),
    });
  }

  async function templateAndQuote(call: Awaited<ReturnType<typeof app>>, count = 24) {
    const template = FleetTemplateSchema.parse(await (await call("POST", `/api/organizations/${home}/fleet/templates`, { name: "Acme support desk v2", body })).json());
    const quote = FleetQuoteSchema.parse(await (await call("POST", `/api/organizations/${customer}/fleet/quotes`, { templateId: template.templateId, count, region: "region_fsn1", plan: "matrix_starter" })).json());
    return { template, quote };
  }

  it("prices a fleet from the catalog and the template's AI budget, with payer and ETA before anything is created", async () => {
    const call = await app();
    const { quote } = await templateAndQuote(call);
    expect(quote).toMatchObject({
      count: 24, planLabel: "Starter", regionLabel: "Falkenstein, Germany", payerLabel: "Paid by Acme Studio", etaMinutes: 6,
      lines: { computeMonthlyUsd: 480, aiEstimateMonthlyUsd: 960, setupUsd: 0, totalMonthlyUsd: 1440 },
    });
    expect(await db.selectFrom("organization_memberships").select("actor_id").where("organization_id", "=", customer).execute()).toHaveLength(3);
  });

  it("refuses fewer than 3 computers, and anyone without fleet rights", async () => {
    const call = await app();
    const { template } = await templateAndQuote(call);
    expect((await call("POST", `/api/organizations/${customer}/fleet/quotes`, { templateId: template.templateId, count: 0, region: "region_fsn1", plan: "matrix_starter" })).status).toBe(422);
    actor = theo;
    expect((await call("POST", `/api/organizations/${customer}/fleet/quotes`, { templateId: template.templateId, count: 3, region: "region_fsn1", plan: "matrix_starter" })).status).toBe(403);
  });

  it("creates one batch per idempotency key, with one queued item per computer, and says when provisioning is not wired", async () => {
    const call = await app();
    const { quote } = await templateAndQuote(call);
    const key = randomUUID();
    const first = FleetBatchSchema.parse(await (await call("POST", `/api/organizations/${customer}/fleet/batches`, { quoteId: quote.quoteId, digest: quote.digest, idempotencyKey: key })).json());
    const again = FleetBatchSchema.parse(await (await call("POST", `/api/organizations/${customer}/fleet/batches`, { quoteId: quote.quoteId, digest: quote.digest, idempotencyKey: key })).json());
    expect(again.batchId).toBe(first.batchId);
    expect(first).toMatchObject({ state: "queued", total: 24, created: 0, failed: 0, provisioningAvailable: false });
    const items = await (db as unknown as Kysely<Record<string, never>>).selectFrom("fleet_batch_items" as never).select("ordinal" as never).execute();
    expect(items).toHaveLength(24);
  });

  it("invalidates the quote when it expires or the template changes", async () => {
    const call = await app();
    const { template, quote } = await templateAndQuote(call);
    await call("PATCH", `/api/organizations/${home}/fleet/templates/${template.templateId}`, { name: template.name, body: { ...body, policies: { ...body.policies, aiBudgetPerPersonUsd: 80 } }, revision: template.revision });
    const changed = await call("POST", `/api/organizations/${customer}/fleet/batches`, { quoteId: quote.quoteId, digest: quote.digest, idempotencyKey: randomUUID() });
    expect(changed.status).toBe(409);
    expect(await changed.json()).toEqual({ error: "Price changed · Review" });
    const fresh = FleetQuoteSchema.parse(await (await call("POST", `/api/organizations/${customer}/fleet/quotes`, { templateId: template.templateId, count: 3, region: "region_ash", plan: "matrix_builder" })).json());
    clock = new Date(clock.getTime() + 11 * 60_000);
    expect((await call("POST", `/api/organizations/${customer}/fleet/batches`, { quoteId: fresh.quoteId, digest: fresh.digest, idempotencyKey: randomUUID() })).status).toBe(409);
  });

  it("refuses a template body over 64 KiB at the body limit and a stale template revision", async () => {
    const call = await app();
    const { template } = await templateAndQuote(call);
    expect((await call("POST", `/api/organizations/${home}/fleet/templates`, { name: "x", body: { ...body, skills: ["a".repeat(70_000)] } })).status).toBe(413);
    expect((await call("PATCH", `/api/organizations/${home}/fleet/templates/${template.templateId}`, { name: "n", body, revision: template.revision + 5 })).status).toBe(409);
  });

  it("D4: lists waiting computers honestly, counts nothing as healthy without computers, and maps created machines", async () => {
    const call = await app();
    const { quote } = await templateAndQuote(call, 3);
    await call("POST", `/api/organizations/${customer}/fleet/batches`, { quoteId: quote.quoteId, digest: quote.digest, idempotencyKey: randomUUID() });
    const waiting = FleetViewSchema.parse(await (await call("GET", `/api/organizations/${customer}/fleet`)).json());
    expect(waiting.summary).toMatchObject({ computers: 0, healthy: 0, waiting: 3, version: null, needsYou: 0 });
    expect(waiting.rows.map((row) => [row.status, row.cpuPercent])).toEqual([["waiting", null], ["waiting", null], ["waiting", null]]);
    // One item gets a running machine that reported in just now; another failed.
    const machineId = randomUUID();
    await sql`INSERT INTO user_machines (machine_id, clerk_user_id, handle, runtime_slot, status, confirmed_bundle_version, last_seen_at, provisioned_at)
      VALUES (${machineId}, ${theo}, 'acme-01', 'primary', 'running', '0.1.33', ${clock.toISOString()}, ${clock.toISOString()})`.execute(db);
    await sql`UPDATE fleet_batch_items SET state = 'created', machine_id = ${machineId} WHERE ordinal = 0`.execute(db);
    await sql`UPDATE fleet_batch_items SET state = 'failed' WHERE ordinal = 1`.execute(db);
    const view = FleetViewSchema.parse(await (await call("GET", `/api/organizations/${customer}/fleet`)).json());
    expect(view.summary).toMatchObject({ computers: 1, healthy: 1, failed: 1, waiting: 1, needsYou: 1, version: { current: "0.1.33", onCurrent: 1, other: 0 } });
    expect(view.rows[0]).toMatchObject({ computer: "acme-01", status: "healthy", version: "0.1.33", cpuPercent: null });
    // Two minutes of silence makes it offline, never silently healthy.
    clock = new Date(clock.getTime() + 3 * 60_000);
    const later = FleetViewSchema.parse(await (await call("GET", `/api/organizations/${customer}/fleet`)).json());
    expect(later.rows[0]!.status).toBe("offline");
    actor = theo;
    expect((await call("GET", `/api/organizations/${customer}/fleet`)).status).toBe(403);
  });
});
