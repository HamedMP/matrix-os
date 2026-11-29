import type Stripe from 'stripe';
import type { FreeOwnerCheckoutCompensation, FreeOwnerCheckoutCompensationInput, FreeOwnerCheckoutRefundStatus } from './stripe-client.js';

/**
 * ENG-520 launch guard: the Stripe side of compensating one blocked Checkout
 * session. Every mutation carries an idempotency key; the SDK client carries
 * the bounded request timeout (MATRIX_STRIPE_API_TIMEOUT_MS).
 *
 * The charge being compensated is the session's own invoice, or, for a card
 * trial whose session invoice charged nothing, the subscription's first paid
 * conversion invoice. The subscription was created by this blocked session,
 * so no invoice outside it is ever read or touched.
 */

const SUBSCRIPTION_INVOICE_PAGE = 100;

function refundStatus(status: string | null): FreeOwnerCheckoutRefundStatus {
  return status === 'succeeded' || status === 'failed' || status === 'canceled' || status === 'requires_action'
    ? status
    : 'pending';
}

function idOf(value: string | { id: string } | null | undefined): string | null {
  return typeof value === 'string' ? value : value?.id ?? null;
}

function stripeErrorCode(error: unknown): unknown {
  return error instanceof Error ? (error as { code?: unknown }).code : undefined;
}

type Outcome = Omit<FreeOwnerCheckoutCompensation, 'blocked' | 'subscriptionId'>;

async function refundInvoicePayment(stripe: Stripe, invoiceId: string, refundRound: number): Promise<Outcome> {
  const payments = await stripe.invoicePayments.list({ invoice: invoiceId, status: 'paid', limit: 10 });
  const paymentIntentId = idOf(payments.data.find((payment) => payment.payment.payment_intent)?.payment.payment_intent);
  if (!paymentIntentId) return { settled: false, refund: null };
  try {
    const refund = await stripe.refunds.create(
      { payment_intent: paymentIntentId, metadata: { matrix_reason: 'free_owner_launch_guard' } },
      { idempotencyKey: `matrix-free-owner-refund:${paymentIntentId}${refundRound > 0 ? `:${refundRound}` : ''}` },
    );
    return { settled: false, refund: { id: refund.id, status: refundStatus(refund.status) } };
  } catch (error: unknown) {
    const code = stripeErrorCode(error);
    // Already fully refunded (for example by an operator): nothing left to compensate.
    if (code === 'charge_already_refunded') return { settled: true, refund: null };
    // A disputed charge cannot be refunded; the dispute decides it. An operator takes over.
    if (code === 'charge_disputed') return { settled: false, refund: null, disputed: true };
    throw error;
  }
}

/**
 * A card trial's session invoice charges nothing; Stripe bills the conversion
 * on a separate invoice. Refund the first paid one; void a conversion invoice
 * still open; wait while one is still a draft that could be finalized.
 */
async function settleTrialConversion(stripe: Stripe, subscriptionId: string, sessionInvoiceId: string | null,
  refundRound: number): Promise<Outcome> {
  const invoices = (await stripe.invoices.list({ subscription: subscriptionId, limit: SUBSCRIPTION_INVOICE_PAGE })).data
    .filter((invoice) => invoice.id !== sessionInvoiceId);
  const conversion = invoices.filter((invoice) => invoice.status === 'paid' && invoice.amount_paid > 0)
    .sort((a, b) => a.created - b.created)[0];
  if (conversion?.id) return refundInvoicePayment(stripe, conversion.id, refundRound);
  for (const invoice of invoices) {
    if (invoice.id && invoice.status === 'open') {
      await stripe.invoices.voidInvoice(invoice.id, {}, { idempotencyKey: `matrix-free-owner-void:${invoice.id}` });
    }
  }
  const draft = invoices.some((invoice) => invoice.status === 'draft' && invoice.amount_due > 0);
  return { settled: !draft, refund: null };
}

export async function compensateFreeOwnerCheckoutWithStripe(
  stripe: Stripe,
  { sessionId, refundId, refundRound, completedAfter, linkSubscription }: FreeOwnerCheckoutCompensationInput,
): Promise<FreeOwnerCheckoutCompensation> {
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  const subscriptionId = idOf(session.subscription);
  if (session.status !== 'complete') {
    // Never paid: nothing to refund once it can no longer be paid.
    return { blocked: true, subscriptionId, settled: session.status === 'expired', refund: null };
  }
  const subscription = subscriptionId ? await stripe.subscriptions.retrieve(subscriptionId) : null;
  if (completedAfter) {
    // Verified completion time: Checkout creates the subscription when the
    // session completes. A session opened after the bound completed after it too.
    // Stripe times are whole seconds: the bound's own second counts as after it,
    // so an ambiguous time never skips a refund.
    const boundSecond = Math.floor(completedAfter.getTime() / 1000);
    const completedInTime = (subscription && subscription.created >= boundSecond) || session.created >= boundSecond;
    if (!completedInTime) return { blocked: false, subscriptionId, settled: true, refund: null };
  }
  const blocked = (outcome: Outcome): FreeOwnerCheckoutCompensation => ({ blocked: true, subscriptionId, ...outcome });
  if (subscriptionId && subscription) {
    // Recorded before canceling, so the cancellation webhook can always find its compensation.
    await linkSubscription(subscriptionId);
    if (subscription.status !== 'canceled' && subscription.status !== 'incomplete_expired') {
      await stripe.subscriptions.cancel(subscriptionId, { invoice_now: false, prorate: false },
        { idempotencyKey: `matrix-free-owner-cancel:${subscriptionId}` });
    }
  }
  if (refundId) {
    const refund = await stripe.refunds.retrieve(refundId);
    return blocked({ settled: false, refund: { id: refund.id, status: refundStatus(refund.status) } });
  }
  const invoiceId = idOf(session.invoice);
  if (!invoiceId) {
    if (session.payment_status !== 'no_payment_required') return blocked({ settled: false, refund: null });
    return blocked(subscriptionId ? await settleTrialConversion(stripe, subscriptionId, null, refundRound) : { settled: true, refund: null });
  }
  const invoice = await stripe.invoices.retrieve(invoiceId);
  if (invoice.status === 'draft') return blocked({ settled: false, refund: null });
  if (invoice.status === 'open') {
    await stripe.invoices.voidInvoice(invoiceId, {}, { idempotencyKey: `matrix-free-owner-void:${invoiceId}` });
    return blocked({ settled: true, refund: null });
  }
  if (invoice.status !== 'paid') return blocked({ settled: true, refund: null });
  if (invoice.amount_paid === 0) {
    return blocked(subscriptionId ? await settleTrialConversion(stripe, subscriptionId, invoiceId, refundRound) : { settled: true, refund: null });
  }
  return blocked(await refundInvoicePayment(stripe, invoiceId, refundRound));
}
