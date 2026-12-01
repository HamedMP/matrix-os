import { z } from 'zod/v4';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import { CLERK_USER_ID_PATTERN } from '../billing/checkout-schemas.js';
import type { Selectable } from 'kysely';
import type { StripeBillingClient, StripeWebhookEvent } from '../billing/stripe-client.js';
import { resolveCheckoutAttempt, type PlatformDB } from '../db.js';
import { cleanupExpiredPrebillingCheckout, getPrebillingIntentByCheckoutAttempt } from '../prebilling-provisioning-store.js';
import { FREE_UPGRADE_TARGET_SLOT } from './slots.js';
import { FREE_UPGRADE_HOLD_LIFETIME_MS } from './holds.js';
import type { FreeUpgradesTable, UpgradeInvoicePayment, UpgradePaymentIdentity } from './schema.js';

const StripeId = z.string().min(1).max(255);
const Metadata = z.object({
  clerk_user_id: z.string().regex(CLERK_USER_ID_PATTERN),
  matrix_free_upgrade_id: z.uuid(),
});
const StripeReference = z.union([StripeId, z.object({ id: StripeId }).transform(({ id }) => id)]);
const Session = z.object({
  id: StripeId,
  client_reference_id: z.string().regex(CLERK_USER_ID_PATTERN),
  mode: z.literal('subscription'),
  status: z.enum(['complete', 'expired']),
  customer: StripeReference.nullish(),
  invoice: StripeReference.nullish(),
  subscription: StripeReference.nullish(),
  payment_status: z.string().optional(),
});
const InitialPaidInvoice = z.object({
  id: StripeId,
  customer: StripeReference,
  status: z.literal('paid'),
  billing_reason: z.literal('subscription_create'),
  amount_paid: z.number().int().positive(),
  amount_remaining: z.literal(0),
  status_transitions: z.object({ paid_at: z.number().int().positive().max(253402300799) }),
  parent: z.object({ subscription_details: z.object({ subscription: StripeReference }) }),
  lines: z.object({
    has_more: z.literal(false),
    data: z.tuple([z.object({
      quantity: z.literal(1),
      pricing: z.object({ price_details: z.object({ price: StripeReference }) }),
    })]),
  }),
});

function stripeMetadata(event: StripeWebhookEvent): unknown {
  const object = event.data.object as {
    metadata?: unknown;
    parent?: { subscription_details?: { metadata?: unknown } };
  } | null;
  return event.type.startsWith('invoice.') ? object?.parent?.subscription_details?.metadata : object?.metadata;
}

function matchesPayment(first: UpgradePaymentIdentity, second: UpgradePaymentIdentity) {
  return first.invoiceId === second.invoiceId && first.subscriptionId === second.subscriptionId
    && first.customerId === second.customerId;
}

function invoicePayment(
  event: StripeWebhookEvent, priceId: string, customerId: string | null,
): UpgradeInvoicePayment | null {
  const parsed = InitialPaidInvoice.safeParse(event.data.object);
  if (!parsed.success) return null;
  const invoice = parsed.data;
  if (invoice.lines.data[0].pricing.price_details.price !== priceId
    || (customerId && invoice.customer !== customerId)) return null;
  return {
    invoiceId: invoice.id, customerId: invoice.customer,
    subscriptionId: invoice.parent.subscription_details.subscription,
    paidAt: new Date(invoice.status_transitions.paid_at * 1000).toISOString(),
  };
}

async function expireAttachedFreeUpgrade(db: PlatformDB, upgrade: Selectable<FreeUpgradesTable>, sessionId: string, at: string) {
  const owner = upgrade.clerk_user_id;
  const intent = await getPrebillingIntentByCheckoutAttempt(db, upgrade.id);
  if (intent) {
    if (intent.clerkUserId !== owner || (intent.stripeSessionId && intent.stripeSessionId !== sessionId)) {
      throw new Error('free_upgrade_prebilling_mismatch');
    }
    await cleanupExpiredPrebillingCheckout(db, {
      intentId: intent.id, clerkUserId: owner, stripeSessionId: sessionId, now: at,
    });
  }
  await resolveCheckoutAttempt(db, sessionId, 'expired', at, true);
  await db.executor.deleteFrom('upgrade_holds').where('upgrade_id', '=', upgrade.id).execute();
  await db.executor.updateTable('free_upgrades')
    .set({ state: 'abandoned', generation: upgrade.generation + 1, stripe_payment: null })
    .where('id', '=', upgrade.id).where('state', '=', 'checkout_pending').where('generation', '=', upgrade.generation)
    .returning('id').executeTakeFirstOrThrow();
}

/** Stripe lookup can retire an unpaid session if its expiry webhook was missed. Only signed events can admit payment. */
export async function reconcileExpiredFreeUpgradeCheckouts(
  db: PlatformDB, env: NodeJS.ProcessEnv, retrieve: StripeBillingClient['retrieveCheckoutSession'], now: Date,
) {
  const at = now.toISOString();
  const due = await db.executor.selectFrom('free_upgrades as upgrade')
    .innerJoin('billing_checkout_attempts as attempt', 'attempt.id', 'upgrade.id')
    .select(['upgrade.id', 'upgrade.clerk_user_id', 'upgrade.stripe_price_id', 'attempt.stripe_session_id'])
    .where('upgrade.state', '=', 'checkout_pending').where('upgrade.checkout_expires_at', '<=', at)
    .where('upgrade.stripe_checkout', 'is', null).where('attempt.stripe_session_id', 'is not', null)
    .where('attempt.status', 'in', ['open', 'expired'])
    .where((eb) => eb.or([eb('upgrade.next_attempt_at', 'is', null), eb('upgrade.next_attempt_at', '<=', at)]))
    .orderBy('upgrade.checkout_expires_at').limit(8).execute();
  const results = await Promise.allSettled(due.map(async (candidate) => {
    if (!candidate.stripe_session_id) return;
    const claimed = await db.executor.updateTable('free_upgrades').set({
      next_attempt_at: new Date(now.getTime() + 60_000).toISOString(),
    }).where('id', '=', candidate.id).where('state', '=', 'checkout_pending').where('stripe_checkout', 'is', null)
      .where((eb) => eb.or([eb('next_attempt_at', 'is', null), eb('next_attempt_at', '<=', at)]))
      .returning('id').executeTakeFirst();
    if (!claimed) return;
    const stripe = await retrieve(candidate.stripe_session_id);
    if (stripe.status !== 'expired' || stripe.clerkUserId !== candidate.clerk_user_id
      || stripe.priceId !== candidate.stripe_price_id) return;
    await withAccountDeletionOwnerLock(db, candidate.clerk_user_id, async (trx) => {
      const current = await trx.executor.selectFrom('free_upgrades').selectAll()
        .where('id', '=', candidate.id).where('clerk_user_id', '=', candidate.clerk_user_id)
        .where('state', '=', 'checkout_pending').where('stripe_checkout', 'is', null).forUpdate().executeTakeFirst();
      if (current) await expireAttachedFreeUpgrade(trx, current, candidate.stripe_session_id!, at);
    }, env);
  }));
  if (results.some(result => result.status === 'rejected')) console.warn('[free-upgrade] unpaid Checkout reconciliation will retry');
}

/**
 * Upgrade-specific events are handled inside the existing insert-once webhook transaction.
 * A paid invoice can arrive before Checkout completes. Persist both and match the session,
 * subscription, invoice, customer and quoted price before admitting a move.
 */
export async function processFreeUpgradePaymentEvent(options: {
  db: PlatformDB;
  event: StripeWebhookEvent;
  at: Date;
  env: NodeJS.ProcessEnv;
}): Promise<boolean> {
  const { event } = options;
  const metadata = Metadata.safeParse(stripeMetadata(event));
  if (!metadata.success) return false;
  const { clerk_user_id: owner, matrix_free_upgrade_id: upgradeId } = metadata.data;
  const at = options.at.toISOString();

  return withAccountDeletionOwnerLock(options.db, owner, async (trx, admission) => {
    const upgrade = await trx.executor.selectFrom('free_upgrades')
      .selectAll().where('id', '=', upgradeId).where('clerk_user_id', '=', owner).executeTakeFirst();
    // Reserved metadata never grants normal billing entitlement before cutover.
    if (!upgrade) return true;
    if (['switched', 'verified', 'source_retired'].includes(upgrade.state)) {
      return event.type.startsWith('checkout.session.');
    }
    if (!admission.newWorkAllowed || upgrade.state !== 'checkout_pending') return true;
    if (event.type !== 'invoice.paid' && event.type !== 'checkout.session.completed'
      && event.type !== 'checkout.session.expired') return true;

    let checkout = upgrade.stripe_checkout;
    let payment = upgrade.stripe_payment;
    if (event.type === 'invoice.paid') {
      const proof = invoicePayment(event, upgrade.stripe_price_id, upgrade.checkout_customer_id);
      if (!proof || (checkout && !matchesPayment(checkout, proof))
        || (payment && matchesPayment(payment, proof))) return true;
      payment = proof;
    } else {
      const session = Session.safeParse(event.data.object);
      if (!session.success || session.data.client_reference_id !== owner) return true;
      const attempt = await trx.executor.selectFrom('billing_checkout_attempts')
        .select(['stripe_session_id', 'status']).where('id', '=', upgradeId).where('clerk_user_id', '=', owner)
        .executeTakeFirst();
      if (attempt?.status === 'creating') throw new Error('free_upgrade_checkout_unattached');
      if (!attempt || attempt.stripe_session_id !== session.data.id) return true;

      if (event.type === 'checkout.session.expired' && session.data.status === 'expired'
        && (attempt.status === 'open' || attempt.status === 'expired') && !checkout) {
        await expireAttachedFreeUpgrade(trx, upgrade, session.data.id, at);
        return true;
      }
      if (event.type !== 'checkout.session.completed' || attempt.status !== 'open') return true;
      const { invoice, subscription, customer, status, payment_status: paymentStatus } = session.data;
      if (status !== 'complete' || paymentStatus !== 'paid' || !invoice || !subscription || !customer
        || (upgrade.checkout_customer_id && customer !== upgrade.checkout_customer_id) || checkout) return true;
      checkout = { invoiceId: invoice, subscriptionId: subscription, customerId: customer };
      if (payment && !matchesPayment(checkout, payment)) payment = null;
    }

    const verified = checkout && payment && matchesPayment(checkout, payment) ? payment : null;
    await trx.executor.updateTable('free_upgrades').set({
      state: verified ? 'paid' : 'checkout_pending', generation: upgrade.generation + 1,
      stripe_checkout: checkout ? JSON.stringify(checkout) : null,
      stripe_payment: payment ? JSON.stringify(payment) : null,
      paid_at: verified?.paidAt ?? null,
    }).where('id', '=', upgradeId).where('state', '=', 'checkout_pending').where('generation', '=', upgrade.generation)
      .returning('id').executeTakeFirstOrThrow();
    if (verified) {
      const attempt = await trx.executor.selectFrom('billing_checkout_attempts').select('stripe_session_id')
        .where('id', '=', upgradeId).executeTakeFirstOrThrow();
      if (!attempt.stripe_session_id || !await resolveCheckoutAttempt(trx, attempt.stripe_session_id, 'paid', at, true)) {
        throw new Error('free_upgrade_checkout_settlement_conflict');
      }
      await trx.executor.updateTable('prebilling_provisioning_intents')
        .set({ payment_confirmed_at: verified.paidAt })
        .where('checkout_attempt_id', '=', upgradeId).where('clerk_user_id', '=', owner)
        .where('runtime_slot', '=', FREE_UPGRADE_TARGET_SLOT).where('payment_confirmed_at', 'is', null)
        .execute();
      await trx.executor.updateTable('upgrade_holds')
        .set({ expires_at: new Date(options.at.getTime() + FREE_UPGRADE_HOLD_LIFETIME_MS).toISOString() })
        .where('upgrade_id', '=', upgradeId).where('expires_at', '<=', at).execute();
    }
    return true;
  }, options.env);
}
