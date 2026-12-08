/**
 * Org billing accounts (WS-11 D7, spec 2789 R-46). Built to the WS-15-reviewed design
 * (requests/ws11-to-ws15-org-billing-design.md, R1–R5):
 *  - R2: one Stripe customer per org. The stored id is read before calling Stripe; a created id is
 *    stored only `WHERE stripe_customer_id IS NULL`; a losing id is logged for cleanup.
 *  - R3: state comes from Stripe's current view of the customer (default card, latest invoice), read
 *    outside any transaction and written with a revision check, never from event order. A write that
 *    loses the revision check reads the row and Stripe again before it retries.
 *  - R1: only a customer stored for this org, whose metadata names this org, can change its state.
 *  - R4: `requireActive` is the server-side check wherever money is committed.
 *  - R5: an org with a Stripe customer can't be deleted until billing is removed.
 * Every Stripe call is outside a database transaction.
 */
import { randomUUID } from "node:crypto";
import type { OrganizationBillingAccount } from "@matrix-os/contracts";
import { sql, type Kysely, type Selectable } from "kysely";
import type { StripeBillingClient } from "../billing/stripe-client.js";
import type { OrganizationPayerBilling } from "../fde-fleet/payer.js";
import { TeamOrgError } from "../team/http.js";
import type { OrganizationBillingAccountsTable, OrgBillingDatabase } from "./database.js";

export type OrgBillingStripe = Required<Pick<StripeBillingClient,
  "createOrganizationCustomer" | "createOrganizationSetupSession" | "adoptOrganizationSetupCard" | "retrieveOrganizationBillingState">>;

type Row = Selectable<OrganizationBillingAccountsTable>;
const MAX_WRITE_ATTEMPTS = 3;

export class OrganizationBillingAccounts {
  constructor(private readonly deps: { db: Kysely<OrgBillingDatabase>; stripe: OrgBillingStripe; appOrigin: string }) {}

  async account(organizationId: string): Promise<OrganizationBillingAccount> {
    const row = await this.row(organizationId);
    return {
      organizationId,
      state: row?.state ?? "none",
      ...(row?.card_brand && row.card_last4 ? { card: { brand: row.card_brand, last4: row.card_last4 } } : {}),
    };
  }

  /** Org admin + step-up are checked by the route. Also serves "update card" from `active`. */
  async startSetup(organizationId: string, organizationName: string): Promise<{ url: string }> {
    await this.deps.db.insertInto("organization_billing_accounts").values({ organization_id: organizationId, state: "none" })
      .onConflict((conflict) => conflict.column("organization_id").doNothing()).execute();
    const row = await this.row(organizationId);
    if (row?.state === "closing") throw new TeamOrgError("conflict", "Billing for this organization is closing");
    let customerId = row?.stripe_customer_id ?? null;
    if (!customerId) {
      const created = await this.deps.stripe.createOrganizationCustomer({ organizationId, name: organizationName, idempotencyKey: `org-customer:${organizationId}:${row?.revision ?? 0}` });
      customerId = await this.claimCustomer(organizationId, created.customerId);
    }
    await this.deps.db.updateTable("organization_billing_accounts")
      .set({ state: "setup_pending", revision: sql`revision + 1`, updated_at: new Date() })
      .where("organization_id", "=", organizationId).where("state", "=", "none").execute();
    const back = `${this.deps.appOrigin}/settings/billing?organization=${encodeURIComponent(organizationId)}`;
    const session = await this.deps.stripe.createOrganizationSetupSession({
      organizationId, customerId, successUrl: `${back}&setup=done`, cancelUrl: back, idempotencyKey: `org-setup:${organizationId}:${randomUUID()}`,
    });
    return { url: session.url };
  }

  /** R2: stores the id only if none is stored; otherwise keeps the stored one and logs the extra customer. */
  async claimCustomer(organizationId: string, customerId: string): Promise<string> {
    const claimed = await this.deps.db.updateTable("organization_billing_accounts")
      .set({ stripe_customer_id: customerId, revision: sql`revision + 1`, updated_at: new Date() })
      .where("organization_id", "=", organizationId).where("stripe_customer_id", "is", null)
      .returning("stripe_customer_id").executeTakeFirst();
    if (claimed?.stripe_customer_id) return claimed.stripe_customer_id;
    const stored = (await this.row(organizationId))?.stripe_customer_id;
    if (!stored) throw new TeamOrgError("unavailable", "Billing is unavailable. Try again.");
    if (stored !== customerId) console.warn("[org-billing] extra Stripe customer for an org; needs cleanup", { organizationId, customerId });
    return stored;
  }

  /** R3 + R1: re-reads Stripe's current state for this org's customer and writes it with a revision check. */
  async syncFromStripe(organizationId: string, event: { customerId: string; setupSessionId?: string }): Promise<void> {
    let row = await this.row(organizationId);
    if (!row) {
      console.warn("[org-billing] event for an org without a billing account", { organizationId });
      return;
    }
    if (!row.stripe_customer_id) await this.claimCustomer(organizationId, event.customerId);
    row = (await this.row(organizationId))!;
    if (row.stripe_customer_id !== event.customerId) {
      console.warn("[org-billing] event customer is not the org's customer; ignored", { organizationId });
      return;
    }
    if (event.setupSessionId) await this.deps.stripe.adoptOrganizationSetupCard({ customerId: event.customerId, setupSessionId: event.setupSessionId });
    // Every attempt reads the row, then Stripe, then writes at that row's revision. A lost write must
    // not reuse its Stripe read: the winner may have stored a newer one (PayerBilling.tla, SyncRetryRereadsStripe).
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt += 1) {
      const current = attempt === 0 ? row : await this.row(organizationId);
      if (!current || current.stripe_customer_id !== event.customerId) return;
      const stripe = await this.deps.stripe.retrieveOrganizationBillingState(event.customerId);
      if (!stripe.deleted && stripe.organizationId !== organizationId) {
        console.warn("[org-billing] customer metadata names another org; ignored", { organizationId });
        return;
      }
      const next = nextState(current, stripe);
      const written = await this.deps.db.updateTable("organization_billing_accounts")
        .set({ ...next, revision: sql`revision + 1`, updated_at: new Date() })
        .where("organization_id", "=", organizationId).where("revision", "=", current.revision)
        .returning("organization_id").executeTakeFirst();
      if (written) return;
    }
    throw new TeamOrgError("unavailable", "Billing is unavailable. Try again."); // non-2xx: Stripe retries
  }

  /** R4: where money is committed. `past_due` and anything but `active` refuse with fixed copy. */
  async requireActive(organizationId: string): Promise<void> {
    const row = await this.row(organizationId);
    if (row?.state === "active") return;
    const name = (await this.deps.db.selectFrom("organizations").select("name").where("organization_id", "=", organizationId).executeTakeFirst())?.name ?? "this organization";
    throw new TeamOrgError("conflict", row?.state === "past_due" ? `Update the card for ${name}` : `Add a card for ${name} first`);
  }

  /** The D5 port (`billing.setOrganizationPayer`): v1 is a check against webhook-fed state; no Stripe call. */
  payerBilling(): OrganizationPayerBilling {
    return {
      setOrganizationPayer: async (input) => {
        const payingOrg = input.payer.kind === "fde_org" ? input.payer.payerOrganizationId : input.organizationId;
        if (!payingOrg) throw new TeamOrgError("conflict", "No FDE organization serves this customer");
        await this.requireActive(payingOrg);
      },
    };
  }

  /** R5: a reason to refuse deleting the org, or null. */
  async deletionBlocker(organizationId: string): Promise<string | null> {
    const row = await this.row(organizationId);
    return row?.stripe_customer_id && row.state !== "none" ? "Remove the organization's billing first" : null;
  }

  private async row(organizationId: string): Promise<Row | undefined> {
    const row = await this.deps.db.selectFrom("organization_billing_accounts").selectAll().where("organization_id", "=", organizationId).executeTakeFirst();
    return row ? { ...row, revision: Number(row.revision) } : undefined;
  }
}

function nextState(current: Row, stripe: Awaited<ReturnType<OrgBillingStripe["retrieveOrganizationBillingState"]>>) {
  if (current.state === "closing") return { state: "closing" as const };
  if (stripe.deleted) return { state: "none" as const, stripe_customer_id: null, card_brand: null, card_last4: null };
  const card = stripe.card ? { card_brand: stripe.card.brand.slice(0, 32), card_last4: /^\d{4}$/.test(stripe.card.last4) ? stripe.card.last4 : null } : { card_brand: null, card_last4: null };
  if (stripe.latestInvoice === "open_past_due") return { state: "past_due" as const, ...card };
  if (stripe.card) return { state: "active" as const, ...card };
  return { state: current.state === "setup_pending" ? "setup_pending" as const : "none" as const, ...card };
}
