import { type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FleetQuoteSchema, FleetTemplateSchema, OrganizationPayerSchema } from "../../../packages/contracts/src/index.js";
import type { OrganizationStripeBillingState } from "../../../packages/platform/src/billing/stripe-client.js";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { createOrganizationMembershipProjection } from "../../../packages/platform/src/organizations/projection.js";
import { PlatformOrganizationRepository } from "../../../packages/platform/src/organizations/repository.js";
import { isStripeTestKey } from "../../../packages/platform/src/org-billing/stripe-mode.js";
import type { TeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { createTeamOrg } from "../../../packages/platform/src/team/wiring.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

/** WS-11 D7 org billing through the real composition, with a fake test-mode Stripe (no network). */
const customer = "org_2acme0000000000000000001";
const home = "org_2finna000000000000000001";
const rosa = "user_rosa00000000000000000";
const theo = "user_theo00000000000000000";
const hamed = "user_hamed0000000000000000";

describe("org billing routes and webhook (WS-11 D7)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<TeamOrgDatabase>;
  let projection: ReturnType<typeof createOrganizationMembershipProjection>;
  let actor: string;
  let stepUp: boolean;
  const roles: Record<string, Record<string, string>> = {
    [customer]: { [rosa]: "org:admin", [theo]: "org:member", [hamed]: "org:member" },
    [home]: { [hamed]: "org:admin" },
  };
  const stripeState = new Map<string, OrganizationStripeBillingState>();
  let customers = 0;
  const stripe = {
    createOrganizationCustomer: vi.fn(async (input: { organizationId: string }) => {
      customers += 1;
      const customerId = `cus_t${customers}`;
      stripeState.set(customerId, { deleted: false, organizationId: input.organizationId, card: null, latestInvoice: "none" });
      return { customerId };
    }),
    createOrganizationSetupSession: vi.fn(async (input: { customerId: string }) => ({ url: `https://checkout.stripe.test/s/${input.customerId}`, id: `cs_${input.customerId}` })),
    adoptOrganizationSetupCard: vi.fn(async (input: { customerId: string }) => {
      stripeState.set(input.customerId, { ...stripeState.get(input.customerId)!, card: { brand: "visa", last4: "4242" } });
    }),
    retrieveOrganizationBillingState: vi.fn(async (customerId: string) => stripeState.get(customerId)!),
  };

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<TeamOrgDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    projection = createOrganizationMembershipProjection({
      repository: new PlatformOrganizationRepository(db), upstream: {
        listOrganizationsForActor: async (actorId) => Object.keys(roles).filter((org) => roles[org]![actorId]),
        listMembers: async (organizationId) => ({
          organization: { organizationId, name: organizationId === customer ? "Acme Studio" : "finna.ai", slug: organizationId === customer ? "acme" : "finna", aiSubmission: "members", sourceUpdatedAt: new Date(1_000) },
          members: Object.entries(roles[organizationId]!).map(([actorId, role]) => ({ membershipId: `m_${organizationId}_${actorId}`, actorId, role, sourceUpdatedAt: new Date(1_000) })),
        }),
      },
    });
    await projection.reconcile(customer);
    await projection.reconcile(home);
    actor = rosa;
    stepUp = true;
    customers = 0;
    stripeState.clear();
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await projection.shutdown();
    await destroyTestPlatformDb(fixture.db);
  });

  async function app() {
    const composition = await createTeamOrg({
      env: { MATRIX_FLAGS: "all" }, db,
      organizations: { repository: new PlatformOrganizationRepository(db), projection },
      resolveActor: async () => actor, resolveStepUp: async () => stepUp, orgBillingStripe: stripe,
    });
    await (db as unknown as Kysely<Record<string, never>>).insertInto("organization_fde_engagements" as never)
      .values({ organization_id: customer, fde_actor_id: hamed, home_organization_id: home, state: "active" } as never)
      .onConflict((conflict) => conflict.doNothing()).execute();
    const call = (method: string, path: string, payload?: unknown) => composition.routes.request(path, {
      method, ...(payload === undefined ? {} : { body: JSON.stringify(payload), headers: { "content-type": "application/json" } }),
    });
    /** What Stripe sends after the setup Checkout completes. */
    const completeSetup = async (organizationId: string, customerId: string) => {
      const event = { id: `evt_${customerId}`, type: "checkout.session.completed", created: 1, data: { object: { id: `cs_${customerId}`, mode: "setup", customer: customerId, metadata: { matrix_billing_kind: "org_setup", organization_id: organizationId } } } };
      const matched = await composition.orgBillingWebhook!.match(event);
      expect(matched).toEqual({ organizationId, customerId, setupSessionId: `cs_${customerId}` });
      await composition.orgBillingWebhook!.handle(matched!);
    };
    return { call, composition, completeSetup };
  }

  it("lets an org admin set up a card through a setup-mode Checkout, and turns active only from the webhook", async () => {
    const { call, completeSetup } = await app();
    expect(await (await call("GET", `/api/organizations/${customer}/billing/account`)).json()).toEqual({ organizationId: customer, state: "none" });
    const setup = await call("POST", `/api/organizations/${customer}/billing/setup`, {});
    expect(setup.status).toBe(200);
    expect(await setup.json()).toEqual({ url: "https://checkout.stripe.test/s/cus_t1" });
    expect((await (await call("GET", `/api/organizations/${customer}/billing/account`)).json()).state).toBe("setup_pending");
    await completeSetup(customer, "cus_t1");
    expect(await (await call("GET", `/api/organizations/${customer}/billing/account`)).json()).toEqual({ organizationId: customer, state: "active", card: { brand: "visa", last4: "4242" } });
  });

  it("refuses setup without a fresh sign-in, from a member, and past the per-org rate limit (R7)", async () => {
    const { call } = await app();
    stepUp = false;
    expect((await call("POST", `/api/organizations/${customer}/billing/setup`, {})).status).toBe(403);
    stepUp = true;
    actor = theo;
    expect((await call("POST", `/api/organizations/${customer}/billing/setup`, {})).status).toBe(403);
    expect((await call("GET", `/api/organizations/${customer}/billing/account`)).status).toBe(403);
    actor = rosa;
    const statuses = [];
    for (let i = 0; i < 6; i += 1) statuses.push((await call("POST", `/api/organizations/${customer}/billing/setup`, {})).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect(stripe.createOrganizationCustomer).toHaveBeenCalledTimes(1);
  });

  it("never routes a per-user checkout to org billing, even with an organization_id in its metadata (R1)", async () => {
    const { composition } = await app();
    const userCheckout = { id: "evt_user", type: "checkout.session.completed", created: 1, data: { object: { id: "cs_u", mode: "subscription", customer: "cus_user", metadata: { organization_id: customer, clerk_user_id: rosa } } } };
    expect(await composition.orgBillingWebhook!.match(userCheckout)).toBeNull();
    const unknownInvoice = { id: "evt_inv", type: "invoice.paid", created: 1, data: { object: { customer: "cus_user" } } };
    expect(await composition.orgBillingWebhook!.match(unknownInvoice)).toBeNull();
  });

  it("denies billing reads and Stripe setup to a quarantined org admin", async () => {
    const { call } = await app();
    await new PlatformOrganizationRepository(db).setMembershipQuarantine({ organizationId: customer, actorId: rosa, quarantined: true });

    expect((await call("GET", `/api/organizations/${customer}/billing/account`)).status).toBe(404);
    expect((await call("POST", `/api/organizations/${customer}/billing/setup`, {})).status).toBe(404);
    expect(stripe.createOrganizationCustomer).not.toHaveBeenCalled();
    expect(stripe.createOrganizationSetupSession).not.toHaveBeenCalled();
  });

  it("refuses the payer approval until the paying org has a card, then applies it", async () => {
    const { call, completeSetup } = await app();
    actor = hamed;
    const before = OrganizationPayerSchema.parse(await (await call("GET", `/api/organizations/${customer}/payer`)).json());
    expect(before.billingAvailable).toBe(true);
    await call("POST", `/api/organizations/${customer}/payer`, { kind: "fde_org", revision: before.revision });
    actor = rosa;
    const waiting = OrganizationPayerSchema.parse(await (await call("GET", `/api/organizations/${customer}/payer`)).json());
    const refused = await call("POST", `/api/organizations/${customer}/payer/decide`, { decision: "approve", revision: waiting.revision });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "Add a card for finna.ai first" });
    // finna.ai's admin sets up its card.
    actor = hamed;
    expect((await call("POST", `/api/organizations/${home}/billing/setup`, {})).status).toBe(200);
    await completeSetup(home, "cus_t1");
    actor = rosa;
    const again = OrganizationPayerSchema.parse(await (await call("GET", `/api/organizations/${customer}/payer`)).json());
    expect((await call("POST", `/api/organizations/${customer}/payer/decide`, { decision: "approve", revision: again.revision })).status).toBe(200);
  });

  it("re-checks the paying org's card at Provision, not trusting the quote (R4)", async () => {
    const { call, completeSetup } = await app();
    actor = hamed;
    const body = { apps: ["mail"], agents: ["claude"], skills: [], integrations: [], policies: { askBeforeCommands: true, noExternalSharing: true, aiBudgetPerPersonUsd: 10 } };
    const template = FleetTemplateSchema.parse(await (await call("POST", `/api/organizations/${home}/fleet/templates`, { name: "Desk", body })).json());
    const quote = FleetQuoteSchema.parse(await (await call("POST", `/api/organizations/${customer}/fleet/quotes`, { templateId: template.templateId, count: 3, region: "region_fsn1", plan: "matrix_starter" })).json());
    const refused = await call("POST", `/api/organizations/${customer}/fleet/batches`, { quoteId: quote.quoteId, digest: quote.digest, idempotencyKey: crypto.randomUUID() });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "Add a card for Acme Studio first" });
    actor = rosa;
    await call("POST", `/api/organizations/${customer}/billing/setup`, {});
    await completeSetup(customer, "cus_t1");
    actor = hamed;
    expect((await call("POST", `/api/organizations/${customer}/fleet/batches`, { quoteId: quote.quoteId, digest: quote.digest, idempotencyKey: crypto.randomUUID() })).status).toBe(201);
  });

  it("only accepts Stripe test-mode keys for org billing", () => {
    expect(isStripeTestKey("sk_test_abc123")).toBe(true);
    expect(isStripeTestKey("rk_test_abc123")).toBe(true);
    expect(isStripeTestKey("sk_live_abc123")).toBe(false);
    expect(isStripeTestKey(undefined)).toBe(false);
  });
});
