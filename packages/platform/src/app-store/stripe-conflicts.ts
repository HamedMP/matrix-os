import { MATRIX_APP_STORE_RUNTIME_SLOT } from '@matrix-os/contracts';
import { sql } from 'kysely';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import type { PlatformDB } from '../db.js';
import { retireFreeOwnerCheckoutAttempt } from '../free-tier/free-owner-compensation.js';
import type { BillingEntitlementStatus } from '../billing.js';
import { logEvent } from '../structured-log.js';
import { appStoreBillsOwner, liveAppStorePlan } from './double-billing.js';
import { LIVE_PAID_STATUSES } from './entitlement-source.js';
import type { AppStoreStripeConflictStatus, AppStoreStripeConflictsTable } from './tables.js';

/**
 * Stripe and the App Store raced for one owner (spec 2796 double-billing
 * guards). Apple's charge cannot be refused or refunded by us, so Stripe's
 * subscription is the one undone: a conflict row is queued in the same
 * transaction that finds the race, and the conflict sweep (conflict-sweep.ts)
 * cancels the subscription and refunds in full every charge of the billing
 * period the conflict began in, and any charge Stripe collects after it.
 *
 * - stripe_first: Stripe already ran the computer; the App Store took it over (takeover.ts).
 * - apple_first: a Stripe checkout opened earlier completed for an App Store subscriber.
 * - test_account: a Stripe subscription reached a sandbox test account, which never holds Stripe plans.
 */

export const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9]{1,255}$/;
const REFUND_ID = /^re_[A-Za-z0-9]{1,255}$/;
const REFUND_STATUSES = ['pending', 'requires_action', 'succeeded', 'failed', 'canceled'] as const;
type RefundStatus = typeof REFUND_STATUSES[number];
/** `metadata.matrix_reason` on every conflict refund (app-store-conflict-stripe.ts). */
export const CONFLICT_REFUND_REASON = 'app_store_conflict';
const REFUND_ROUND = /^[0-3]$/;

const isLive = (status: string) => (LIVE_PAID_STATUSES as readonly string[]).includes(status);

export function conflictStatusForRefund(refundStatus: RefundStatus): AppStoreStripeConflictStatus {
  if (refundStatus === 'succeeded') return 'done';
  if (refundStatus === 'failed' || refundStatus === 'canceled') return 'refund_failed';
  return 'refund_pending';
}

export function alertConflictRefundFailed(clerkUserId: string | null, stripeSubscriptionId: string, source: string): void {
  logEvent('ERROR', 'app_store.stripe_conflict_refund_failed', {
    clerkUserId: clerkUserId ?? undefined, stripeSubscriptionId, source, alert: 'support',
  });
}

/** Queues the refund of one Stripe subscription, inside the caller's transaction. True when newly queued. */
export async function queueAppStoreConflict(trx: PlatformDB, input: {
  stripeSubscriptionId: string;
  clerkUserId: string;
  direction: AppStoreStripeConflictsTable['direction'];
  originalTransactionId: string | null;
  resize?: { machineId: string; serverType: string } | null;
  at: Date;
}): Promise<boolean> {
  const row = await trx.executor.insertInto('app_store_stripe_conflicts').values({
    stripe_subscription_id: input.stripeSubscriptionId,
    clerk_user_id: input.clerkUserId,
    direction: input.direction,
    original_transaction_id: input.originalTransactionId,
    status: 'pending',
    refund_id: null,
    refund_status: null,
    machine_id: input.resize?.machineId ?? null,
    resize_server_type: input.resize?.serverType ?? null,
    resize_status: input.resize ? 'pending' : null,
    lease_until: null,
    created_at: input.at,
    updated_at: input.at,
    completed_at: null,
  }).onConflict((oc) => oc.column('stripe_subscription_id').doNothing())
    .returning('stripe_subscription_id').executeTakeFirst();
  if (row) {
    logEvent('WARNING', 'app_store.stripe_conflict_queued', {
      clerkUserId: input.clerkUserId, stripeSubscriptionId: input.stripeSubscriptionId, direction: input.direction,
    });
  }
  return Boolean(row);
}

/**
 * Stripe webhook, subscription projection: true when this Stripe
 * subscription must never be recorded, because the App Store already bills
 * the owner or the owner is a sandbox test account. Its refund is queued.
 * Takes the owner lock the entitlement writes take, so an App Store purchase
 * committing at the same time is seen here or sees this subscription (and
 * takes the computer over). A subscription already recorded always flows
 * through, so its cancellation is recorded too; when it bills the computer
 * the App Store bills (Stripe collected a lapsed plan after Apple took over),
 * its refund is queued all the same. `status` and `runtimeSlot` are the
 * projection's; a checkout carries neither.
 */
export async function holdStripeSubscription(trx: PlatformDB, input: {
  clerkUserId: string;
  stripeSubscriptionId: string;
  status?: BillingEntitlementStatus;
  runtimeSlot?: string;
  sandboxAllowlist: ReadonlySet<string> | undefined;
  at: Date;
}): Promise<boolean> {
  if (!SUBSCRIPTION_ID.test(input.stripeSubscriptionId)) return false;
  return withAccountDeletionOwnerLock(trx, input.clerkUserId, async (locked) => {
    const recorded = await locked.executor.selectFrom('billing_subscriptions').select('runtime_slot')
      .where('stripe_subscription_id', '=', input.stripeSubscriptionId).executeTakeFirst();
    if (recorded) {
      if (recorded.runtime_slot !== MATRIX_APP_STORE_RUNTIME_SLOT || !input.status || !isLive(input.status)) return false;
      const plan = await liveAppStorePlan(locked, input.clerkUserId);
      if (plan?.originalTransactionId) {
        await queueAppStoreConflict(locked, { ...input, direction: 'apple_first', originalTransactionId: plan.originalTransactionId });
      }
      return false;
    }
    const queued = await locked.executor.selectFrom('app_store_stripe_conflicts').select('stripe_subscription_id')
      .where('stripe_subscription_id', '=', input.stripeSubscriptionId).executeTakeFirst();
    if (queued) return true;
    if (input.sandboxAllowlist?.has(input.clerkUserId)) {
      // Real money reached a test account (spec 2796 sandbox rule): refunded, and support hears of it.
      if (await queueAppStoreConflict(locked, { ...input, direction: 'test_account', originalTransactionId: null })) {
        logEvent('ERROR', 'app_store.test_account_stripe_payment', {
          clerkUserId: input.clerkUserId, stripeSubscriptionId: input.stripeSubscriptionId, alert: 'support',
        });
      }
      return true;
    }
    const plan = await liveAppStorePlan(locked, input.clerkUserId);
    if (!plan?.originalTransactionId) return false;
    await queueAppStoreConflict(locked, { ...input, direction: 'apple_first', originalTransactionId: plan.originalTransactionId });
    return true;
  });
}

function subscriptionIdOf(session: unknown): string | null {
  if (!session || typeof session !== 'object') return null;
  const ref = (session as { subscription?: unknown }).subscription;
  const id = typeof ref === 'string' ? ref : ref && typeof ref === 'object' ? (ref as { id?: unknown }).id : null;
  return typeof id === 'string' && SUBSCRIPTION_ID.test(id) ? id : null;
}

/**
 * Stripe webhook, checkout.session.completed: a subscription checkout that
 * completes for an owner the App Store bills (or a test account) provisions
 * nothing. Its refund is queued and the attempt is retired. Returns the
 * owner when refused, for the caller to expire the checkout's preparation.
 */
export async function refuseStripeCheckoutForAppStore(trx: PlatformDB, input: {
  sessionId: string;
  sessionOwner: string | null;
  session: unknown;
  sandboxAllowlist: ReadonlySet<string> | undefined;
  at: Date;
}): Promise<string | null> {
  const stripeSubscriptionId = subscriptionIdOf(input.session);
  if (!stripeSubscriptionId) return null;
  const attempt = await trx.executor.selectFrom('billing_checkout_attempts').select('clerk_user_id')
    .where('stripe_session_id', '=', input.sessionId).executeTakeFirst();
  if (attempt && input.sessionOwner && attempt.clerk_user_id !== input.sessionOwner) return null;
  const owner = attempt?.clerk_user_id ?? input.sessionOwner;
  if (!owner) return null;
  if (!await holdStripeSubscription(trx, { ...input, clerkUserId: owner, stripeSubscriptionId })) return null;
  await retireFreeOwnerCheckoutAttempt(trx, input.sessionId, 'abandoned', input.at.toISOString(), true);
  return owner;
}

/** Stripe webhook: suspend and resume never act on the slot the App Store bills. */
export async function appStoreBillsSlot(trx: PlatformDB, clerkUserId: string, runtimeSlot: string): Promise<boolean> {
  return runtimeSlot === MATRIX_APP_STORE_RUNTIME_SLOT && appStoreBillsOwner(trx, clerkUserId);
}

/**
 * Stripe webhook, subscription projection: a conflicting subscription that
 * has ended was refunded, so the period Stripe had sold grants nothing once
 * the App Store plan ends (stored with no period end and no grace, as ENG-520
 * stores a refunded compensated subscription).
 */
export async function appStoreConflictSubscriptionEnded(trx: PlatformDB, stripeSubscriptionId: string, status: string): Promise<boolean> {
  if (status !== 'canceled' && status !== 'ended') return false;
  const row = await trx.executor.selectFrom('app_store_stripe_conflicts').select('stripe_subscription_id')
    .where('stripe_subscription_id', '=', stripeSubscriptionId).executeTakeFirst();
  return Boolean(row);
}

function conflictRefundOf(value: unknown): { id: string; status: RefundStatus; subscriptionId: string; round: number } | null {
  if (!value || typeof value !== 'object') return null;
  const refund = value as { id?: unknown; status?: unknown; metadata?: unknown };
  const metadata = (refund.metadata && typeof refund.metadata === 'object' ? refund.metadata : {}) as Record<string, unknown>;
  const status = REFUND_STATUSES.find((candidate) => candidate === refund.status);
  const { matrix_reason: reason, matrix_subscription_id: subscriptionId, matrix_refund_round: round } = metadata;
  if (typeof refund.id !== 'string' || !REFUND_ID.test(refund.id) || !status || reason !== CONFLICT_REFUND_REASON
    || typeof subscriptionId !== 'string' || !SUBSCRIPTION_ID.test(subscriptionId)
    || typeof round !== 'string' || !REFUND_ROUND.test(round)) return null;
  return { id: refund.id, status, subscriptionId, round: Number(round) };
}

/**
 * Applies a refund webhook to the conflict whose subscription the refund
 * names in its metadata. A conflict can hold several refunds (one per charge
 * of the period, and one per retry round), so the refund the row last reported
 * is not the only one heard of. A failure in the current round sends the
 * conflict back to the sweep and pages support; a success makes the sweep look
 * again at once. False when the refund is not one of ours.
 */
export async function applyAppStoreConflictRefundEvent(trx: PlatformDB, value: unknown, at: Date): Promise<boolean> {
  const refund = conflictRefundOf(value);
  if (!refund) return false;
  if (conflictStatusForRefund(refund.status) === 'refund_failed') {
    const row = await trx.executor.updateTable('app_store_stripe_conflicts')
      .set({
        status: 'refund_failed', refund_id: refund.id, refund_status: refund.status, next_attempt_at: null, completed_at: null,
        updated_at: at, generation: sql<number>`generation + 1`,
      })
      .where('stripe_subscription_id', '=', refund.subscriptionId)
      .where('refund_round', '=', refund.round)
      .where('status', '!=', 'refund_failed')
      .returning('clerk_user_id')
      .executeTakeFirst();
    if (row) alertConflictRefundFailed(row.clerk_user_id, refund.subscriptionId, 'webhook');
  } else if (refund.status === 'succeeded') {
    await trx.executor.updateTable('app_store_stripe_conflicts')
      .set({
        next_attempt_at: null, updated_at: at, generation: sql<number>`generation + 1`,
        refund_status: sql<RefundStatus | null>`CASE WHEN refund_id = ${refund.id} THEN 'succeeded' ELSE refund_status END`,
      })
      .where('stripe_subscription_id', '=', refund.subscriptionId)
      .where('status', '=', 'refund_pending')
      .execute();
  }
  const known = await trx.executor.selectFrom('app_store_stripe_conflicts').select('stripe_subscription_id')
    .where('stripe_subscription_id', '=', refund.subscriptionId).executeTakeFirst();
  return Boolean(known);
}

/**
 * A payment Stripe still collected on a conflicting subscription re-arms it,
 * so the sweep refunds that charge too. A failed refund keeps its round. True
 * when one exists.
 */
export async function rearmAppStoreConflict(trx: PlatformDB, stripeSubscriptionId: string, at: Date): Promise<boolean> {
  const row = await trx.executor.updateTable('app_store_stripe_conflicts')
    .set({
      status: sql<AppStoreStripeConflictStatus>`CASE WHEN status = 'refund_failed' THEN status ELSE 'pending' END`,
      next_attempt_at: null, completed_at: null, updated_at: at, generation: sql<number>`generation + 1`,
    })
    .where('stripe_subscription_id', '=', stripeSubscriptionId)
    .returning('stripe_subscription_id')
    .executeTakeFirst();
  return Boolean(row);
}
