import Stripe from 'stripe';
import { createHash } from 'node:crypto';
import { compensateFreeOwnerCheckoutWithStripe } from './billing/free-owner-stripe-compensation.js';
import type {
  StripeBillingClient,
  StripeAiCreditCheckoutSessionInput,
  StripeCheckoutSessionInput,
  StripeWebhookEvent,
} from './billing-routes.js';

// Keep the requested API version aligned with the generated types shipped by
// the newest Stripe SDK eligible under the repository's seven-day age gate.
export const MATRIX_STRIPE_API_VERSION = '2026-07-29.dahlia';
export const MATRIX_STRIPE_API_TIMEOUT_MS = 10_000;

function stripeAttributionMetadata(
  attribution: StripeCheckoutSessionInput['attribution'],
): Record<string, string> {
  if (!attribution) return {};
  return Object.fromEntries(
    Object.entries({
      matrix_attr_rdt_cid: attribution.rdt_cid,
      matrix_attr_utm_source: attribution.utm_source,
      matrix_attr_utm_medium: attribution.utm_medium,
      matrix_attr_utm_campaign: attribution.utm_campaign,
      matrix_attr_utm_content: attribution.utm_content,
      matrix_attr_utm_term: attribution.utm_term,
      matrix_attr_landing_path: attribution.landing_path,
    }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

function checkoutIntegrationIdentifier(
  prefix: 'matrix-subscription' | 'matrix-ai-credit',
  idempotencyKey: string,
): string {
  // Stripe requires retries with an idempotency key to send byte-for-byte
  // equivalent parameters. Derive the opaque suffix from that server-owned
  // key so a process retry does not mutate the Checkout request.
  const suffix = [...createHash('sha256').update(`${prefix}\0${idempotencyKey}`).digest().subarray(0, 8)]
    .map((value) => String.fromCharCode(97 + (value % 26)))
    .join('');
  return `${prefix}-${suffix}`;
}

export function createStripeBillingClient(options: {
  secretKey: string;
  stripe?: Stripe;
}): StripeBillingClient {
  const stripe = options.stripe ?? new Stripe(options.secretKey, {
    apiVersion: MATRIX_STRIPE_API_VERSION,
    typescript: true,
    timeout: MATRIX_STRIPE_API_TIMEOUT_MS,
  });

  return {
    apiTimeoutMs: MATRIX_STRIPE_API_TIMEOUT_MS,

    async createCheckoutSession(input: StripeCheckoutSessionInput) {
      const metadata = {
        clerk_user_id: input.clerkUserId,
        matrix_attr_reddit_pending: '1',
        matrix_attr_reddit_expires_at: input.redditAttributionExpiresAt,
        matrix_region_slug: input.regionSlug,
        matrix_runtime_slot: input.runtimeSlot,
        ...(input.prebillingIntentId
          ? { matrix_prebilling_intent_id: input.prebillingIntentId }
          : {}),
        ...stripeAttributionMetadata(input.attribution),
        ...(input.planSlug && input.interval ? {
          matrix_plan_slug: input.planSlug, matrix_billing_interval: input.interval,
          matrix_trial_days: String(input.trialPeriodDays ?? 0),
        } : {}),
        ...(input.googleAnalytics ? {
          matrix_google_client_id: input.googleAnalytics.clientId,
          matrix_google_analytics_consent: input.googleAnalytics.analyticsConsent,
          matrix_google_ad_user_data: input.googleAnalytics.adUserData,
          matrix_google_ad_personalization: input.googleAnalytics.adPersonalization,
          matrix_google_expires_at: String(input.googleAnalytics.expiresAt),
        } : {}),
      };
      const session = await stripe.checkout.sessions.create({
        mode: input.mode,
        integration_identifier: `matrix_checkout_${stableLetterSuffix(input.idempotencyKey)}`,
        ...(input.customerId ? { customer: input.customerId } : {}),
        client_reference_id: input.clerkUserId,
        line_items: [{ price: input.priceId, quantity: 1 }],
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        allow_promotion_codes: input.allowPromotionCodes,
        automatic_tax: { enabled: input.automaticTax },
        ...(input.expiresAt ? { expires_at: Math.floor(Date.parse(input.expiresAt) / 1_000) } : {}),
        ...(input.paymentMethodMode === 'card_required'
          ? { payment_method_collection: 'always' as const }
          : {}),
        metadata,
        subscription_data: {
          ...(input.trialPeriodDays
            ? {
              trial_period_days: input.trialPeriodDays,
              trial_settings: {
                end_behavior: { missing_payment_method: 'cancel' as const },
              },
            }
            : {}),
          metadata,
        },
        tax_id_collection: { enabled: true },
        ...(input.customerId
          ? {
            customer_update: {
              address: 'auto' as const,
              name: 'auto' as const,
            },
          }
          : {}),
      }, { idempotencyKey: input.idempotencyKey });
      if (!session.url) {
        throw new Error('Stripe checkout session missing redirect URL');
      }
      return {
        url: session.url,
        id: session.id,
        ...(session.expires_at
          ? { expiresAt: new Date(session.expires_at * 1_000).toISOString() }
          : {}),
      };
    },

    async clearSubscriptionAttribution(subscriptionId) {
      await stripe.subscriptions.update(subscriptionId, {
        metadata: {
          matrix_attr_reddit_pending: '',
          matrix_attr_reddit_expires_at: '',
          matrix_attr_rdt_cid: '',
          matrix_attr_utm_source: '',
          matrix_attr_utm_medium: '',
          matrix_attr_utm_campaign: '',
          matrix_attr_utm_content: '',
          matrix_attr_utm_term: '',
          matrix_attr_landing_path: '',
        },
      });
    },

    async createAiCreditCheckoutSession(input: StripeAiCreditCheckoutSessionInput) {
      const metadata = {
        matrix_checkout_kind: 'ai_credit_addon',
        matrix_owner_id: input.clerkUserId,
        matrix_machine_id: input.machineId,
        matrix_runtime_slot: input.runtimeSlot,
        matrix_ai_credit_package_id: input.packageId,
        matrix_ai_credit_request_id: input.requestId,
        matrix_ai_credit_price_id: input.priceId,
        matrix_ai_credit_microusd: String(input.amountMicrousd),
      };
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        integration_identifier: checkoutIntegrationIdentifier('matrix-ai-credit', input.idempotencyKey),
        client_reference_id: input.clerkUserId,
        line_items: [{ price: input.priceId, quantity: 1 }],
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        automatic_tax: { enabled: input.automaticTax },
        metadata,
        payment_intent_data: { metadata },
      }, { idempotencyKey: input.idempotencyKey });
      if (!session.url) throw new Error('Stripe checkout session missing redirect URL');
      return { url: session.url, id: session.id };
    },

    async compensateFreeOwnerCheckout(input) {
      return compensateFreeOwnerCheckoutWithStripe(stripe, input);
    },

    async expireCheckoutSession(id) {
      let session: Stripe.Checkout.Session;
      try {
        session = await stripe.checkout.sessions.expire(id);
      } catch (expireError: unknown) {
        try {
          session = await stripe.checkout.sessions.retrieve(id);
        } catch (retrieveError: unknown) {
          console.warn(
            '[billing] checkout expiry reconciliation failed:',
            retrieveError instanceof Error ? retrieveError.name : typeof retrieveError,
          );
          throw expireError;
        }
      }
      if (session.status !== 'open' && session.status !== 'complete' && session.status !== 'expired') {
        throw new Error('Stripe checkout session missing status');
      }
      return {
        status: session.status,
        url: session.url,
        clerkUserId: session.client_reference_id,
        priceId: null,
        regionSlug: session.metadata?.matrix_region_slug ?? null,
      };
    },

    async retrieveTrackingCheckout(id) {
      return stripe.checkout.sessions.retrieve(id, { expand: ['line_items.data.price', 'subscription'] });
    },
    async retrieveTrackingInvoice(id) {
      return stripe.invoices.retrieve(id, { expand: ['payments.data.payment.payment_intent'] });
    },
    async retrieveCheckoutSession(id) {
      const session = await stripe.checkout.sessions.retrieve(id, {
        expand: ['line_items.data.price'],
      });
      if (session.status !== 'open' && session.status !== 'complete' && session.status !== 'expired') {
        throw new Error('Stripe checkout session missing status');
      }
      const price = session.line_items?.data[0]?.price;
      return {
        status: session.status,
        url: session.url,
        clerkUserId: session.client_reference_id,
        priceId: typeof price === 'string' ? price : (price?.id ?? null),
        regionSlug: session.metadata?.matrix_region_slug ?? null,
      };
    },

    async retrieveRecurringPrice(id) {
      const price = await stripe.prices.retrieve(id);
      const interval = price.recurring?.interval;
      if (
        price.unit_amount === null
        || !Number.isInteger(price.unit_amount)
        || price.unit_amount < 0
        || !/^[a-z]{3}$/.test(price.currency)
        || (interval !== 'month' && interval !== 'year')
        || !Number.isInteger(price.recurring?.interval_count)
        || (price.recurring?.interval_count ?? 0) < 1
      ) {
        throw new Error('Stripe recurring price is incomplete');
      }
      return {
        priceId: price.id,
        unitAmountMinor: price.unit_amount,
        currency: price.currency,
        interval: interval === 'month' ? 'monthly' : 'annual',
        intervalCount: price.recurring!.interval_count,
      };
    },

    async createPortalSession(input) {
      const session = await stripe.billingPortal.sessions.create({
        customer: input.customerId,
        return_url: input.returnUrl,
      });
      return { url: session.url };
    },

    constructWebhookEvent(rawBody, signature, webhookSecret): StripeWebhookEvent {
      return stripe.webhooks.constructEvent(rawBody, signature, webhookSecret) as StripeWebhookEvent;
    },

    async listBillingDetails(input) {
      const [customer, invoices] = await Promise.all([
        stripe.customers.retrieve(input.customerId, { expand: ['invoice_settings.default_payment_method'] }),
        stripe.invoices.list({
          customer: input.customerId, limit: input.limit,
          ...(input.startingAfter ? { starting_after: input.startingAfter } : {}),
          expand: ['data.lines'],
        }),
      ]);
      const method = !customer.deleted ? customer.invoice_settings?.default_payment_method : null;
      const card = method && typeof method === 'object' ? method.card : null;
      return {
        paymentMethod: card ? { brand: card.brand, last4: card.last4, expMonth: card.exp_month, expYear: card.exp_year } : null,
        invoices: invoices.data.flatMap((invoice) => (invoice.id ? [{
          id: invoice.id, created: invoice.created, amountPaid: invoice.amount_paid, amountDue: invoice.amount_due,
          currency: invoice.currency, status: invoice.status ?? null, description: invoice.description ?? null,
          firstLineDescription: invoice.lines?.data[0]?.description ?? null, pdfUrl: invoice.invoice_pdf ?? null,
        }] : [])),
        hasMore: invoices.has_more,
      };
    },

    // Org billing (WS-11 D7). Every org object carries the explicit discriminator
    // matrix_billing_kind=org_setup, so per-user webhook branches never see it.
    async createOrganizationCustomer(input) {
      const customer = await stripe.customers.create({
        name: input.name.slice(0, 200),
        metadata: { matrix_billing_kind: 'org_setup', organization_id: input.organizationId },
      }, { idempotencyKey: input.idempotencyKey });
      return { customerId: customer.id };
    },

    async createOrganizationSetupSession(input) {
      const metadata = { matrix_billing_kind: 'org_setup', organization_id: input.organizationId };
      const session = await stripe.checkout.sessions.create({
        mode: 'setup',
        currency: 'usd',
        customer: input.customerId,
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        metadata,
        setup_intent_data: { metadata },
      }, { idempotencyKey: input.idempotencyKey });
      if (!session.url) throw new Error('Stripe setup session missing redirect URL');
      return { url: session.url, id: session.id };
    },

    async adoptOrganizationSetupCard(input) {
      const session = await stripe.checkout.sessions.retrieve(input.setupSessionId, { expand: ['setup_intent'] });
      const intent = session.setup_intent;
      if (!intent || typeof intent === 'string' || intent.status !== 'succeeded' || session.customer !== input.customerId) return;
      const paymentMethod = typeof intent.payment_method === 'string' ? intent.payment_method : intent.payment_method?.id;
      if (!paymentMethod) return;
      await stripe.customers.update(input.customerId, { invoice_settings: { default_payment_method: paymentMethod } });
    },

    async retrieveOrganizationBillingState(customerId) {
      const customer = await stripe.customers.retrieve(customerId, { expand: ['invoice_settings.default_payment_method'] });
      if ('deleted' in customer && customer.deleted) {
        return { deleted: true, organizationId: null, card: null, latestInvoice: 'none' as const };
      }
      const method = customer.invoice_settings?.default_payment_method;
      const card = method && typeof method !== 'string' && method.card ? { brand: method.card.brand, last4: method.card.last4 } : null;
      const invoices = await stripe.invoices.list({ customer: customerId, limit: 1 });
      const latest = invoices.data[0];
      const nowSeconds = Math.floor(Date.now() / 1_000);
      const latestInvoice = !latest ? 'none' as const
        : latest.status === 'paid' ? 'paid' as const
          : latest.status === 'open' && ((latest.attempt_count ?? 0) > 0 || (latest.due_date !== null && latest.due_date < nowSeconds)) ? 'open_past_due' as const
            : latest.status === 'open' ? 'open' as const : 'none' as const;
      const organizationId = customer.metadata?.matrix_billing_kind === 'org_setup' ? customer.metadata.organization_id ?? null : null;
      return { deleted: false, organizationId, card, latestInvoice };
    },
  };
}

function stableLetterSuffix(idempotencyKey: string): string {
  const bytes = createHash('sha256').update(idempotencyKey).digest().subarray(0, 8);
  return Array.from(bytes, (value) => String.fromCharCode(97 + (value % 26))).join('');
}

export function createUnavailableStripeBillingClient(): StripeBillingClient {
  const unavailable = async () => {
    throw new Error('Stripe billing is not configured');
  };
  return {
    apiTimeoutMs: MATRIX_STRIPE_API_TIMEOUT_MS,
    createCheckoutSession: unavailable,
    clearSubscriptionAttribution: unavailable,
    createAiCreditCheckoutSession: unavailable,
    expireCheckoutSession: unavailable,
    compensateFreeOwnerCheckout: unavailable,
    retrieveCheckoutSession: unavailable,
    retrieveRecurringPrice: unavailable,
    createPortalSession: unavailable,
    constructWebhookEvent() {
      throw new Error('Stripe billing is not configured');
    },
  };
}
