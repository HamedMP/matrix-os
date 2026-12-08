import { getBillingCustomerByStripeCustomerId, type PlatformDB } from '../db.js';
import type { StripeBillingClient } from '../billing/stripe-client.js';
import { withAccountDeletionAdmission } from './admission.js';

/** Fence outbound billing creates through the bounded provider call, before deletion acceptance can commit. */
export function createAccountDeletionGuardedStripeClient(
  db: PlatformDB,
  client: StripeBillingClient,
  env: NodeJS.ProcessEnv = process.env,
): StripeBillingClient {
  return {
    apiTimeoutMs: client.apiTimeoutMs,
    createCheckoutSession: (input) => withAccountDeletionAdmission(db, input.clerkUserId,
      async () => client.createCheckoutSession(input), env),
    createAiCreditCheckoutSession: (input) => withAccountDeletionAdmission(db, input.clerkUserId,
      async () => client.createAiCreditCheckoutSession(input), env),
    createPortalSession: async (input) => {
      const customer = await getBillingCustomerByStripeCustomerId(db, input.customerId);
      if (!customer) throw new Error('Billing unavailable');
      return withAccountDeletionAdmission(db, customer.clerkUserId,
        async () => client.createPortalSession(input), env);
    },
    ...(client.expireCheckoutSession
      ? { expireCheckoutSession: client.expireCheckoutSession.bind(client) }
      : {}),
    ...(client.retrieveTrackingCheckout ? { retrieveTrackingCheckout: client.retrieveTrackingCheckout.bind(client) } : {}),
    ...(client.retrieveTrackingInvoice ? { retrieveTrackingInvoice: client.retrieveTrackingInvoice.bind(client) } : {}),
    // Read-only (spec 2792 LC-9): owners keep seeing invoices during the deletion grace period.
    ...(client.listBillingDetails ? { listBillingDetails: client.listBillingDetails.bind(client) } : {}),
    retrieveCheckoutSession: client.retrieveCheckoutSession.bind(client),
    retrieveRecurringPrice: client.retrieveRecurringPrice.bind(client),
    constructWebhookEvent: client.constructWebhookEvent.bind(client),
    ...(client.clearSubscriptionAttribution
      ? { clearSubscriptionAttribution: client.clearSubscriptionAttribution.bind(client) } : {}),
  };
}
