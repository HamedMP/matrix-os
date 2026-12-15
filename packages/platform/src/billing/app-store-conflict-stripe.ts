import type Stripe from 'stripe';
import type { FreeOwnerCheckoutRefundStatus } from './stripe-client.js';

/**
 * Spec 2796 double-billing guards, Stripe side: a Stripe subscription that
 * raced an App Store plan is canceled at once (no proration, no final
 * invoice) and every charge of the billing period the conflict began in is
 * refunded in full: the period's own invoice and any paid invoice after it (a
 * plan change, a renewal Stripe collected before the cancellation). Open
 * invoices are voided. Each pass reads the refunds from Stripe, so nothing is
 * refunded twice and no refund is lost when several are open at once. Every
 * mutation carries an idempotency key; the SDK client carries the bounded
 * request timeout (MATRIX_STRIPE_API_TIMEOUT_MS).
 */

export interface AppStoreConflictSettlementInput {
  subscriptionId: string;
  /** Each retry after a failed refund is a new round: a new idempotency key. */
  refundRound: number;
  /** When the conflict was found: its billing period is the one refunded. */
  since: Date;
}

export interface AppStoreConflictSettlement {
  /** False while a charge could still be collected or a refund is open. */
  settled: boolean;
  /** An open refund, or one that failed this round; null when every charge is refunded. */
  refund: { id: string; status: FreeOwnerCheckoutRefundStatus } | null;
  /** Support takes over: a charge is disputed, or a paid invoice has no payment to refund. */
  support?: 'dispute' | 'no_payment';
}

const SUBSCRIPTION_INVOICE_PAGE = 100;
const REFUND_PAGE = 100;
/** The invoices that open a billing period. */
const PERIOD_INVOICE_REASONS = new Set(['subscription_create', 'subscription_cycle']);
const REFUND_REASON = 'app_store_conflict';

type ChargeOutcome =
  | { kind: 'refunded' }
  | { kind: 'open' | 'failed'; refund: { id: string; status: FreeOwnerCheckoutRefundStatus } }
  | { kind: 'dispute' | 'no_payment' };

function refundStatus(status: string | null): FreeOwnerCheckoutRefundStatus {
  return status === 'succeeded' || status === 'failed' || status === 'canceled' || status === 'requires_action'
    ? status
    : 'pending';
}

function outcomeOf(refund: Pick<Stripe.Refund, 'id' | 'status'>): ChargeOutcome {
  const status = refundStatus(refund.status);
  if (status === 'succeeded') return { kind: 'refunded' };
  return { kind: status === 'failed' || status === 'canceled' ? 'failed' : 'open', refund: { id: refund.id, status } };
}

function idOf(value: string | { id: string } | null | undefined): string | null {
  return typeof value === 'string' ? value : value?.id ?? null;
}

function stripeErrorCode(error: unknown): unknown {
  return error instanceof Error ? (error as { code?: unknown }).code : undefined;
}

/** The paid invoices to refund: from the invoice that opened the period the conflict began in, onwards. */
function chargesToRefund(invoices: Stripe.Invoice[], since: Date): Stripe.Invoice[] {
  const sinceSeconds = Math.floor(since.getTime() / 1000);
  const oldestFirst = [...invoices].sort((a, b) => a.created - b.created);
  const periodStart = oldestFirst.findLastIndex((invoice) => invoice.created <= sinceSeconds
    && PERIOD_INVOICE_REASONS.has(invoice.billing_reason ?? ''));
  return oldestFirst.slice(Math.max(periodStart, 0))
    .filter((invoice) => invoice.id && invoice.status === 'paid' && invoice.amount_paid > 0);
}

async function refundCharge(stripe: Stripe, subscriptionId: string, invoiceId: string, refundRound: number): Promise<ChargeOutcome> {
  const payments = await stripe.invoicePayments.list({ invoice: invoiceId, status: 'paid', limit: 10 });
  const paymentIntentId = idOf(payments.data.find((payment) => payment.payment.payment_intent)?.payment.payment_intent);
  if (!paymentIntentId) return { kind: 'no_payment' };
  const ours = (await stripe.refunds.list({ payment_intent: paymentIntentId, limit: REFUND_PAGE })).data
    .filter((refund) => refund.metadata?.matrix_reason === REFUND_REASON);
  const standing = ours.find((refund) => refund.status === 'succeeded')
    ?? ours.find((refund) => refund.status === 'pending' || refund.status === 'requires_action')
    // A refund that failed this round waits for the next round.
    ?? ours.find((refund) => refund.metadata?.matrix_refund_round === String(refundRound));
  if (standing) return outcomeOf(standing);
  try {
    // No amount: Stripe refunds what is left of the payment, in full.
    const refund = await stripe.refunds.create(
      {
        payment_intent: paymentIntentId,
        metadata: { matrix_reason: REFUND_REASON, matrix_subscription_id: subscriptionId, matrix_refund_round: String(refundRound) },
      },
      { idempotencyKey: `matrix-app-store-conflict-refund:${paymentIntentId}${refundRound > 0 ? `:${refundRound}` : ''}` },
    );
    return outcomeOf(refund);
  } catch (error: unknown) {
    const code = stripeErrorCode(error);
    // Already refunded in full (for example by an operator): nothing left to give back.
    if (code === 'charge_already_refunded') return { kind: 'refunded' };
    if (code === 'charge_disputed') return { kind: 'dispute' };
    throw error;
  }
}

export async function settleAppStoreConflictWithStripe(
  stripe: Stripe,
  { subscriptionId, refundRound, since }: AppStoreConflictSettlementInput,
): Promise<AppStoreConflictSettlement> {
  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  if (subscription.status !== 'canceled' && subscription.status !== 'incomplete_expired') {
    await stripe.subscriptions.cancel(subscriptionId, { invoice_now: false, prorate: false },
      { idempotencyKey: `matrix-app-store-conflict-cancel:${subscriptionId}` });
  }
  const invoices = (await stripe.invoices.list({ subscription: subscriptionId, limit: SUBSCRIPTION_INVOICE_PAGE })).data;
  for (const invoice of invoices) {
    if (invoice.id && invoice.status === 'open') {
      await stripe.invoices.voidInvoice(invoice.id, {}, { idempotencyKey: `matrix-app-store-conflict-void:${invoice.id}` });
    }
  }
  let failed: AppStoreConflictSettlement['refund'] = null;
  let open: AppStoreConflictSettlement['refund'] = null;
  for (const invoice of chargesToRefund(invoices, since)) {
    const outcome = await refundCharge(stripe, subscriptionId, invoice.id!, refundRound);
    if (outcome.kind === 'dispute' || outcome.kind === 'no_payment') return { settled: false, refund: null, support: outcome.kind };
    if (outcome.kind === 'failed') failed ??= outcome.refund;
    if (outcome.kind === 'open') open ??= outcome.refund;
  }
  if (failed || open) return { settled: false, refund: failed ?? open };
  // Every charge is refunded: settled unless a draft could still be finalized and charged.
  return { settled: !invoices.some((invoice) => invoice.status === 'draft' && invoice.amount_due > 0), refund: null };
}
