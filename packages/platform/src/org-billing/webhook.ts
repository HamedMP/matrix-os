/**
 * Org billing webhook branch (WS-11 D7; WS-15 review answer 1, R1, R3). Called by the shared Stripe
 * handler after signature verification and before its per-user branches. Routes only on the explicit
 * discriminator `matrix_billing_kind = "org_setup"` (setup-mode Checkout, setup intents, customers) or on
 * an invoice whose customer is a stored org customer; never on "has organization_id".
 * The work (`syncFromStripe`) re-reads Stripe, so duplicates are harmless; a failure is rethrown so the
 * shared handler answers non-2xx and Stripe retries.
 */
import type { Kysely } from "kysely";
import type { StripeWebhookEvent } from "../billing/stripe-client.js";
import type { OrganizationBillingAccounts } from "./accounts.js";
import type { OrgBillingDatabase } from "./database.js";

export interface OrgBillingEvent {
  organizationId: string;
  customerId: string;
  setupSessionId?: string;
}

type Metadata = Record<string, unknown> | null | undefined;
const ORG_KIND = "org_setup";
const SETUP_EVENTS = new Set(["checkout.session.completed", "checkout.session.expired"]);
const CUSTOMER_EVENTS = new Set(["customer.updated", "customer.deleted"]);
const INVOICE_EVENTS = new Set(["invoice.paid", "invoice.payment_failed"]);

function orgFromMetadata(metadata: Metadata): string | null {
  if (!metadata || metadata.matrix_billing_kind !== ORG_KIND) return null;
  const id = metadata.organization_id;
  return typeof id === "string" && /^org_[A-Za-z0-9]{1,124}$/.test(id) ? id : null;
}

function customerOf(object: { customer?: unknown; id?: unknown }, fallbackToId = false): string | null {
  const value = typeof object.customer === "string" ? object.customer
    : object.customer && typeof object.customer === "object" ? (object.customer as { id?: unknown }).id
      : fallbackToId ? object.id : null;
  return typeof value === "string" && value.startsWith("cus_") ? value : null;
}

export async function matchOrgBillingEvent(db: Kysely<OrgBillingDatabase>, event: StripeWebhookEvent): Promise<OrgBillingEvent | null> {
  const object = (event.data.object ?? {}) as { mode?: unknown; metadata?: Metadata; customer?: unknown; id?: unknown };
  if (SETUP_EVENTS.has(event.type) || event.type === "setup_intent.succeeded") {
    if (SETUP_EVENTS.has(event.type) && object.mode !== "setup") return null;
    const organizationId = orgFromMetadata(object.metadata);
    const customerId = customerOf(object);
    if (!organizationId || !customerId) return null;
    const setupSessionId = event.type === "checkout.session.completed" && typeof object.id === "string" ? object.id : undefined;
    return { organizationId, customerId, ...(setupSessionId ? { setupSessionId } : {}) };
  }
  if (CUSTOMER_EVENTS.has(event.type)) {
    const organizationId = orgFromMetadata(object.metadata);
    const customerId = customerOf(object, true);
    return organizationId && customerId ? { organizationId, customerId } : null;
  }
  if (INVOICE_EVENTS.has(event.type)) {
    const customerId = customerOf(object);
    if (!customerId) return null;
    const row = await db.selectFrom("organization_billing_accounts").select("organization_id").where("stripe_customer_id", "=", customerId).executeTakeFirst();
    return row ? { organizationId: row.organization_id, customerId } : null;
  }
  return null;
}

export async function handleOrgBillingEvent(accounts: OrganizationBillingAccounts, event: OrgBillingEvent): Promise<void> {
  await accounts.syncFromStripe(event.organizationId, {
    customerId: event.customerId,
    ...(event.setupSessionId ? { setupSessionId: event.setupSessionId } : {}),
  });
}
