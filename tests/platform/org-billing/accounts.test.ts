import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrganizationStripeBillingState } from "../../../packages/platform/src/billing/stripe-client.js";
import { bootstrapPlatformOrganizationDatabase } from "../../../packages/platform/src/organizations/database.js";
import { bootstrapTeamOrgDatabase } from "../../../packages/platform/src/team/database.js";
import { bootstrapFdeFleetDatabase } from "../../../packages/platform/src/fde-fleet/database.js";
import { bootstrapOrgBillingDatabase, type OrgBillingDatabase } from "../../../packages/platform/src/org-billing/database.js";
import { OrganizationBillingAccounts } from "../../../packages/platform/src/org-billing/accounts.js";
import { TeamOrgError } from "../../../packages/platform/src/team/http.js";
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from "../platform-db-test-helper.js";

/** WS-11 D7 org billing accounts, against a fake Stripe (test mode only; no network). R1–R4 of the WS-15 review. */
const org = "org_2acme0000000000000000001";
const other = "org_2beta0000000000000000001";

function fakeStripe() {
  let customers = 0;
  const state = new Map<string, OrganizationStripeBillingState>();
  return {
    state,
    createOrganizationCustomer: vi.fn(async (input: { organizationId: string }) => {
      customers += 1;
      const customerId = `cus_test${customers}`;
      state.set(customerId, { deleted: false, organizationId: input.organizationId, card: null, latestInvoice: "none" });
      return { customerId };
    }),
    createOrganizationSetupSession: vi.fn(async (input: { customerId: string }) => ({ url: `https://checkout.stripe.test/setup/${input.customerId}`, id: `cs_test_${input.customerId}` })),
    adoptOrganizationSetupCard: vi.fn(async (input: { customerId: string }) => {
      const current = state.get(input.customerId)!;
      state.set(input.customerId, { ...current, card: { brand: "visa", last4: "4242" } });
    }),
    retrieveOrganizationBillingState: vi.fn(async (customerId: string) => state.get(customerId)!),
  };
}

describe("org billing accounts (WS-11 D7)", () => {
  let fixture: TestPlatformDb;
  let db: Kysely<OrgBillingDatabase>;
  let stripe: ReturnType<typeof fakeStripe>;
  let accounts: OrganizationBillingAccounts;

  beforeEach(async () => {
    fixture = await createTestPlatformDb();
    db = fixture.db.kysely as unknown as Kysely<OrgBillingDatabase>;
    await bootstrapPlatformOrganizationDatabase(db);
    await bootstrapTeamOrgDatabase(db);
    await bootstrapFdeFleetDatabase(db);
    await bootstrapOrgBillingDatabase(db);
    for (const [id, name, slug] of [[org, "Acme Studio", "acme"], [other, "Beta Labs", "beta"]] as const) {
      await sql`INSERT INTO organizations (organization_id, name, slug, ai_submission, lifecycle, source_updated_at, verified_at)
        VALUES (${id}, ${name}, ${slug}, 'members', 'active', now(), now())`.execute(db);
    }
    stripe = fakeStripe();
    accounts = new OrganizationBillingAccounts({ db, stripe, appOrigin: "https://app.matrix-os.com" });
  });

  afterEach(async () => {
    await destroyTestPlatformDb(fixture.db);
  });

  it("starts with no account, then setup creates one customer and a setup session without charging", async () => {
    expect(await accounts.account(org)).toEqual({ organizationId: org, state: "none" });
    const { url } = await accounts.startSetup(org, "Acme Studio");
    expect(url).toBe("https://checkout.stripe.test/setup/cus_test1");
    expect(await accounts.account(org)).toEqual({ organizationId: org, state: "setup_pending" });
    await accounts.startSetup(org, "Acme Studio");
    expect(stripe.createOrganizationCustomer).toHaveBeenCalledTimes(1); // the stored id is read first (R2)
    expect(stripe.createOrganizationCustomer.mock.calls[0]![0]).toMatchObject({ organizationId: org, idempotencyKey: expect.stringMatching(new RegExp(`^org-customer:${org}:`)) });
  });

  it("keeps one customer per org when a late retry creates a second one (R2)", async () => {
    await sql`INSERT INTO organization_billing_accounts (organization_id, stripe_customer_id, state) VALUES (${org}, 'cus_first', 'setup_pending')`.execute(db);
    // Simulate the race: the row had no id when read, another request stored one before this write.
    const created = await accounts.claimCustomer(org, "cus_late");
    expect(created).toBe("cus_first");
    expect((await db.selectFrom("organization_billing_accounts").select("stripe_customer_id").where("organization_id", "=", org).executeTakeFirstOrThrow()).stripe_customer_id).toBe("cus_first");
  });

  it("becomes active only from Stripe's current state, and follows payment failure and recovery (R3)", async () => {
    await accounts.startSetup(org, "Acme Studio");
    await accounts.syncFromStripe(org, { customerId: "cus_test1", setupSessionId: "cs_test_cus_test1" });
    expect(await accounts.account(org)).toEqual({ organizationId: org, state: "active", card: { brand: "visa", last4: "4242" } });
    stripe.state.set("cus_test1", { ...stripe.state.get("cus_test1")!, latestInvoice: "open_past_due" });
    await accounts.syncFromStripe(org, { customerId: "cus_test1" });
    expect((await accounts.account(org)).state).toBe("past_due");
    stripe.state.set("cus_test1", { ...stripe.state.get("cus_test1")!, latestInvoice: "paid" });
    await accounts.syncFromStripe(org, { customerId: "cus_test1" });
    expect((await accounts.account(org)).state).toBe("active");
    stripe.state.set("cus_test1", { deleted: true, organizationId: null, card: null, latestInvoice: "none" });
    await accounts.syncFromStripe(org, { customerId: "cus_test1" });
    expect(await accounts.account(org)).toEqual({ organizationId: org, state: "none" });
  });

  // PayerBilling.tla AccountWriteNeverGoesBack: a handler that lost its write must not retry with its old Stripe read.
  it("stores Stripe's final state when two webhook handlers interleave and the slower one retries (R3)", async () => {
    await accounts.startSetup(org, "Acme Studio");
    await accounts.syncFromStripe(org, { customerId: "cus_test1", setupSessionId: "cs_test_cus_test1" });
    expect((await accounts.account(org)).state).toBe("active");
    const readsBefore = stripe.retrieveOrganizationBillingState.mock.calls.length;
    // Handler A reads the row and Stripe ("active"). Before A writes, the invoice fails and handler B
    // reads the same row revision and Stripe ("past_due") and writes first.
    stripe.retrieveOrganizationBillingState.mockImplementationOnce(async (customerId: string) => {
      const readByA = stripe.state.get(customerId)!;
      stripe.state.set(customerId, { ...readByA, latestInvoice: "open_past_due" });
      await accounts.syncFromStripe(org, { customerId });
      return readByA;
    });
    await accounts.syncFromStripe(org, { customerId: "cus_test1" });
    expect(stripe.state.get("cus_test1")!.latestInvoice).toBe("open_past_due");
    expect((await accounts.account(org)).state).toBe("past_due");
    // A read Stripe again for its second attempt: A twice, B once.
    expect(stripe.retrieveOrganizationBillingState.mock.calls.length - readsBefore).toBe(3);
  });

  it("checks the customer's org again on a retry and drops the write when it no longer names this org (R1)", async () => {
    await accounts.startSetup(org, "Acme Studio");
    stripe.state.set("cus_test1", { deleted: false, organizationId: org, card: { brand: "visa", last4: "4242" }, latestInvoice: "paid" });
    stripe.retrieveOrganizationBillingState.mockImplementationOnce(async (customerId: string) => {
      const read = stripe.state.get(customerId)!;
      stripe.state.set(customerId, { ...read, organizationId: other });
      await sql`UPDATE organization_billing_accounts SET revision = revision + 1 WHERE organization_id = ${org}`.execute(db);
      return read;
    });
    await accounts.syncFromStripe(org, { customerId: "cus_test1" });
    expect(await accounts.account(org)).toEqual({ organizationId: org, state: "setup_pending" });
  });

  it("ignores an event whose customer is not this org's (R1)", async () => {
    await accounts.startSetup(org, "Acme Studio");
    stripe.state.set("cus_other", { deleted: false, organizationId: other, card: { brand: "visa", last4: "1111" }, latestInvoice: "paid" });
    await accounts.syncFromStripe(org, { customerId: "cus_other" });
    expect((await accounts.account(org)).state).toBe("setup_pending");
    // A customer stored for the org whose metadata names another org is not trusted either.
    stripe.state.set("cus_test1", { deleted: false, organizationId: other, card: { brand: "visa", last4: "2222" }, latestInvoice: "paid" });
    await accounts.syncFromStripe(org, { customerId: "cus_test1" });
    expect((await accounts.account(org)).state).toBe("setup_pending");
  });

  it("lets money be committed only while the payer's account is active (R4)", async () => {
    await expect(accounts.requireActive(org)).rejects.toMatchObject({ code: "conflict", publicMessage: "Add a card for Acme Studio first" });
    await accounts.startSetup(org, "Acme Studio");
    await accounts.syncFromStripe(org, { customerId: "cus_test1", setupSessionId: "cs_test_cus_test1" });
    await expect(accounts.requireActive(org)).resolves.toBeUndefined();
    stripe.state.set("cus_test1", { ...stripe.state.get("cus_test1")!, latestInvoice: "open_past_due" });
    await accounts.syncFromStripe(org, { customerId: "cus_test1" });
    const error = await accounts.requireActive(org).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TeamOrgError);
    expect((error as TeamOrgError).publicMessage).toBe("Update the card for Acme Studio");
  });

  it("checks the paying org through the payer port: the customer, or the FDE org that re-bills", async () => {
    const billing = accounts.payerBilling();
    await expect(billing.setOrganizationPayer({ organizationId: org, payer: { kind: "fde_org", payerOrganizationId: other }, idempotencyKey: "k1" }))
      .rejects.toMatchObject({ publicMessage: "Add a card for Beta Labs first" });
    await accounts.startSetup(other, "Beta Labs");
    await accounts.syncFromStripe(other, { customerId: "cus_test1", setupSessionId: "cs_test_cus_test1" });
    await expect(billing.setOrganizationPayer({ organizationId: org, payer: { kind: "fde_org", payerOrganizationId: other }, idempotencyKey: "k2" })).resolves.toBeUndefined();
  });

  it("blocks deleting an org whose billing account still has a Stripe customer (R5)", async () => {
    expect(await accounts.deletionBlocker(org)).toBeNull();
    await accounts.startSetup(org, "Acme Studio");
    expect(await accounts.deletionBlocker(org)).toBe("Remove the organization's billing first");
  });
});
