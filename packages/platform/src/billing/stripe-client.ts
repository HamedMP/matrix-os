import type { MatrixBillingInterval, MatrixBillingPlanSlug } from '../billing.js';
import type { DeveloperToolId } from '../developer-tools.js';
import type { MatrixHostedBillingRegionSlug } from '@matrix-os/contracts';
import type { GoogleAnalyticsAttribution } from './checkout-schemas.js';
import type { MarketingAttribution } from './checkout-schemas.js';

/** Extracted verbatim from packages/platform/src/billing-routes.ts (S01 / T007): Stripe client and webhook event contracts. */

export const MAX_STRIPE_API_TIMEOUT_MS = 10_000;

export type FreeOwnerCheckoutRefundStatus = 'pending' | 'requires_action' | 'succeeded' | 'failed' | 'canceled';

/**
 * Cancel the blocked session's subscription (no proration, no final invoice),
 * then settle only the charge it caused: void its invoice while open, or
 * refund its payment once paid (for a card trial, the first paid conversion
 * invoice). With `refundId` the existing refund is polled instead of creating
 * one; `refundRound` > 0 starts a new refund after a failed one.
 */
export interface FreeOwnerCheckoutCompensationInput {
  sessionId: string;
  refundId: string | null;
  refundRound: number;
  /** When set, compensate only if Stripe shows the session completed at or after it (else `blocked: false`). */
  completedAfter: Date | null;
  /** Persists the session's subscription before it is canceled; a failure aborts the cancel. */
  linkSubscription: (subscriptionId: string) => Promise<void>;
}

export interface FreeOwnerCheckoutCompensation {
  /** False when the session completed before the owner joined free: a legitimate purchase, left untouched. */
  blocked: boolean;
  subscriptionId: string | null;
  /** False while the charge could still be collected. */
  settled: boolean;
  refund: { id: string; status: FreeOwnerCheckoutRefundStatus } | null;
  /** The charge is disputed and cannot be refunded; an operator takes over. */
  disputed?: true;
}

export interface StripeCheckoutSessionInput {
  idempotencyKey: string;
  clerkUserId: string;
  customerId?: string;
  priceId: string;
  mode: 'subscription';
  automaticTax: boolean;
  allowPromotionCodes: boolean;
  regionSlug: string;
  runtimeSlot: string;
  redditAttributionExpiresAt: string;
  trialPeriodDays?: number | null;
  paymentMethodMode?: 'card_required' | 'dynamic';
  prebillingIntentId?: string;
  attribution?: MarketingAttribution;
  googleAnalytics?: GoogleAnalyticsAttribution;
  planSlug?: MatrixBillingPlanSlug;
  interval?: MatrixBillingInterval;
  expiresAt?: string;
  successUrl: string;
  cancelUrl: string;
}

export interface StripeCheckoutSessionProjection {
  status: 'open' | 'complete' | 'expired';
  url: string | null;
  clerkUserId: string | null;
  priceId: string | null;
  regionSlug: string | null;
}

export interface StripeAiCreditCheckoutSessionInput {
  idempotencyKey: string;
  requestId: string;
  clerkUserId: string;
  machineId: string;
  runtimeSlot: string;
  packageId: string;
  priceId: string;
  amountMicrousd: number;
  automaticTax: boolean;
  successUrl: string;
  cancelUrl: string;
}

export interface StripeRecurringPriceProjection {
  priceId: string;
  unitAmountMinor: number;
  currency: string;
  interval: MatrixBillingInterval;
  intervalCount: number;
}

export interface StripeBillingClient {
  apiTimeoutMs: number;
  /**
   * Implementations must use a bounded network timeout. Checkout creates the
   * Stripe Customer when needed; the signed subscription webhook links it back
   * to the Clerk user from server-written metadata.
   */
  createCheckoutSession(input: StripeCheckoutSessionInput): Promise<{
    url: string;
    id: string;
    expiresAt?: string;
  }>;
  clearSubscriptionAttribution?(subscriptionId: string): Promise<void>;
  createAiCreditCheckoutSession(input: StripeAiCreditCheckoutSessionInput): Promise<{
    url: string;
    id: string;
  }>;
  expireCheckoutSession?(id: string): Promise<StripeCheckoutSessionProjection>;
  /** ENG-520 launch guard compensation for one blocked Checkout session (free-owner-stripe-compensation.ts). */
  compensateFreeOwnerCheckout?(input: FreeOwnerCheckoutCompensationInput): Promise<FreeOwnerCheckoutCompensation>;
  retrieveTrackingCheckout?(id: string): Promise<unknown>;
  retrieveTrackingInvoice?(id: string): Promise<unknown>;
  retrieveCheckoutSession(id: string): Promise<StripeCheckoutSessionProjection>;
  retrieveRecurringPrice(id: string): Promise<StripeRecurringPriceProjection>;
  createPortalSession(input: {
    customerId: string;
    returnUrl: string;
  }): Promise<{ url: string }>;
  constructWebhookEvent(rawBody: string, signature: string, webhookSecret: string): StripeWebhookEvent;
  /** Spec 2792 LC-9: the customer's default card and one page of invoices (bounded by the client timeout). */
  listBillingDetails?(input: { customerId: string; limit: number; startingAfter?: string }): Promise<StripeBillingDetailsProjection>;
  /** Org billing (WS-11 D7, spec 2789 R-46): one Stripe customer per org, tagged `matrix_billing_kind=org_setup`. */
  createOrganizationCustomer?(input: { organizationId: string; name: string; idempotencyKey: string }): Promise<{ customerId: string }>;
  /** Checkout in setup mode for an org's card (no charge). */
  createOrganizationSetupSession?(input: { organizationId: string; customerId: string; successUrl: string; cancelUrl: string; idempotencyKey: string }): Promise<{ url: string; id: string }>;
  /** Makes a completed setup session's card the customer's default; idempotent. */
  adoptOrganizationSetupCard?(input: { customerId: string; setupSessionId: string }): Promise<void>;
  /** The customer's current billing state, read from Stripe (never from event order). */
  retrieveOrganizationBillingState?(customerId: string): Promise<OrganizationStripeBillingState>;
}

export interface StripeBillingDetailsProjection {
  paymentMethod: { brand: string; last4: string; expMonth: number; expYear: number } | null;
  invoices: Array<{
    id: string; created: number; amountPaid: number; amountDue: number; currency: string;
    status: string | null; description: string | null; firstLineDescription: string | null; pdfUrl: string | null;
  }>;
  hasMore: boolean;
}


export interface OrganizationStripeBillingState {
  deleted: boolean;
  /** The org this customer was created for (customer metadata), to check against the stored owner. */
  organizationId: string | null;
  card: { brand: string; last4: string } | null;
  /** Status of the most recent invoice, if any. */
  latestInvoice: "paid" | "open_past_due" | "open" | "none";
}

export interface StripeWebhookEvent {
  id: string;
  type: string;
  created: number;
  data: { object: unknown };
}
