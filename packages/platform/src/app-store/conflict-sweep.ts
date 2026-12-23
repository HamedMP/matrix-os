import type { StripeBillingClient } from '../billing/stripe-client.js';
import { ResizeMachineRequestSchema } from '../customer-vps-schema.js';
import type { CustomerVpsService } from '../customer-vps-types.js';
import type { PlatformDB } from '../db.js';
import { MAX_REFUND_ROUNDS } from '../free-tier/free-owner-compensation.js';
import { errorNameOf, logEvent } from '../structured-log.js';
import { alertConflictRefundFailed, conflictStatusForRefund } from './stripe-conflicts.js';
import type { AppStoreStripeConflictsTable } from './tables.js';

/**
 * The conflict sweep (spec 2796 double-billing guards): for each queued Stripe
 * subscription that raced an App Store plan, cancel it and refund in full
 * every charge of the period the conflict began in, and resize a taken-over
 * computer up to Apple's larger plan. Stripe and the resize primitive are
 * called only here, outside any database transaction. A row is due at
 * `next_attempt_at` and is leased while a sweep works on it: the sweep renews
 * its lease before working on the row and before a resize (which can outlast
 * the claim), skips a row whose lease another sweep took, and writes its
 * Stripe result only while it still holds the lease. Webhooks only make a row
 * due; they never touch the lease. `generation` counts webhook updates, so a
 * sweep never overwrites a newer refund event. Lifecycle, retries and alerts
 * follow the ENG-520 compensation: a failed refund is retried up to
 * MAX_REFUND_ROUNDS rounds, then left `refund_failed` for support; a disputed
 * charge, a charge with no payment to refund, and a request Stripe refuses
 * outright go to support at once. Access never depends on the refund.
 */

const SWEEP_BATCH = 25;
const LEASE_MS = 5 * 60_000;
/** Longer than a resize takes: four bounded provider waits (RESIZE_STATUS_POLL_TIMEOUT_MS) and their calls. */
const RESIZE_LEASE_MS = 30 * 60_000;
const RECHECK_MS = 30 * 60_000;
const MAX_RETRY_DELAY_MS = 60 * 60_000;
/** Resize attempts before support takes over; the computer keeps running meanwhile. */
const MAX_RESIZE_ATTEMPTS = 5;

type Row = Pick<AppStoreStripeConflictsTable, 'stripe_subscription_id' | 'clerk_user_id' | 'status' | 'refund_id'
  | 'machine_id' | 'resize_server_type' | 'resize_status'> & {
  refund_round: number; attempts: number; resize_attempts: number; generation: number; created_at: Date; lease_until: Date | null;
};
type StripeUpdate = Partial<Pick<AppStoreStripeConflictsTable, 'status' | 'refund_id' | 'refund_status'>> & {
  refund_round?: number; completed_at?: Date | null;
};

export interface AppStoreConflictSweepDeps {
  db: PlatformDB;
  stripe: Pick<StripeBillingClient, 'settleAppStoreConflict'>;
  customerVps?: Pick<CustomerVpsService, 'resize'>;
  now?: () => Date;
}

const backoff = (attempts: number, at: Date) => new Date(at.getTime() + Math.min(2 ** attempts * 60_000, MAX_RETRY_DELAY_MS));
const SUPPORT: StripeUpdate = { status: 'refund_failed', refund_round: MAX_REFUND_ROUNDS };

async function claim(db: PlatformDB, at: Date): Promise<Row[]> {
  return db.transaction(async (trx) => {
    const due = await trx.executor.selectFrom('app_store_stripe_conflicts').select('stripe_subscription_id')
      .where((eb) => eb.or([
        eb('status', 'in', ['pending', 'awaiting_settlement', 'refund_pending']),
        eb.and([eb('status', '=', 'refund_failed'), eb('refund_round', '<', MAX_REFUND_ROUNDS)]),
        eb('resize_status', '=', 'pending'),
      ]))
      .where((eb) => eb.or([eb('lease_until', 'is', null), eb('lease_until', '<=', at)]))
      .where((eb) => eb.or([eb('next_attempt_at', 'is', null), eb('next_attempt_at', '<=', at)]))
      .orderBy('created_at').limit(SWEEP_BATCH)
      .forUpdate().skipLocked()
      .execute();
    if (due.length === 0) return [];
    return trx.executor.updateTable('app_store_stripe_conflicts')
      .set({ lease_until: new Date(at.getTime() + LEASE_MS), updated_at: at })
      .where('stripe_subscription_id', 'in', due.map((row) => row.stripe_subscription_id))
      .returning(['stripe_subscription_id', 'clerk_user_id', 'status', 'refund_id', 'refund_round', 'attempts', 'generation',
        'machine_id', 'resize_server_type', 'resize_status', 'resize_attempts', 'created_at', 'lease_until'])
      .execute();
  });
}

/** Moves this sweep's lease on a row to `until`; null when the lease lapsed and another sweep took the row. */
async function renewLease(db: PlatformDB, row: Row, lease: Date | null, until: Date): Promise<Date | null> {
  if (!lease) return null;
  const renewed = await db.executor.updateTable('app_store_stripe_conflicts').set({ lease_until: until })
    .where('stripe_subscription_id', '=', row.stripe_subscription_id).where('lease_until', '=', lease)
    .returning('stripe_subscription_id').executeTakeFirst();
  return renewed ? until : null;
}

/** Gives the row back to the next pass at once, if this sweep still holds it. */
async function releaseLease(db: PlatformDB, row: Row, lease: Date): Promise<void> {
  await db.executor.updateTable('app_store_stripe_conflicts').set({ lease_until: null })
    .where('stripe_subscription_id', '=', row.stripe_subscription_id).where('lease_until', '=', lease).execute();
}

/** A request Stripe refuses as such (a missing object, a bad parameter): retrying never helps. */
function permanentStripeError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { type, statusCode } = error as { type?: unknown; statusCode?: unknown };
  return type === 'StripeInvalidRequestError' && (statusCode === 400 || statusCode === 404);
}

/** Cancels and refunds through Stripe. Returns the row's new Stripe state and when it is next due (null: due now). */
async function settleWithStripe(deps: AppStoreConflictSweepDeps, row: Row, at: Date): Promise<{ update: StripeUpdate; next: Date | null }> {
  const settle = deps.stripe.settleAppStoreConflict?.bind(deps.stripe);
  if (!settle) return { update: {}, next: new Date(at.getTime() + RECHECK_MS) };
  // A retry after a failed refund starts a new refund round (a new idempotency key).
  const refundRound = row.status === 'refund_failed' ? row.refund_round + 1 : row.refund_round;
  try {
    const result = await settle({ subscriptionId: row.stripe_subscription_id, refundRound, since: row.created_at });
    if (result.support) {
      alertConflictRefundFailed(row.clerk_user_id, row.stripe_subscription_id, result.support);
      return { update: SUPPORT, next: null };
    }
    if (result.refund) {
      const status = conflictStatusForRefund(result.refund.status);
      if (status === 'refund_failed') alertConflictRefundFailed(row.clerk_user_id, row.stripe_subscription_id, 'poll');
      return {
        update: { status, refund_id: result.refund.id, refund_status: result.refund.status, refund_round: refundRound,
          completed_at: status === 'done' ? at : null },
        next: status === 'refund_pending' ? new Date(at.getTime() + RECHECK_MS) : null,
      };
    }
    if (result.settled) return { update: { status: 'done', refund_round: refundRound, completed_at: at }, next: null };
    // A charge could still be collected: check again later.
    return { update: { status: 'awaiting_settlement' }, next: new Date(at.getTime() + RECHECK_MS) };
  } catch (error: unknown) {
    logEvent('ERROR', 'app_store.stripe_conflict_failed', {
      clerkUserId: row.clerk_user_id ?? undefined, stripeSubscriptionId: row.stripe_subscription_id, errorName: errorNameOf(error),
    });
    if (permanentStripeError(error)) {
      alertConflictRefundFailed(row.clerk_user_id, row.stripe_subscription_id, 'stripe_error');
      return { update: SUPPORT, next: null };
    }
    return { update: {}, next: backoff(row.attempts + 1, at) };
  }
}

/**
 * Resizes the taken-over computer up. Returns when the resize is next due, or
 * undefined when nothing is left. The outcome is a fact about the computer, so
 * it is recorded even by a sweep whose lease ran out; only a pending resize
 * takes it.
 */
async function resizeUp(deps: AppStoreConflictSweepDeps, row: Row, at: Date): Promise<Date | undefined> {
  const resizeAttempts = row.resize_attempts + 1;
  const record = (resizeStatus: 'pending' | 'done' | 'failed') => deps.db.executor.updateTable('app_store_stripe_conflicts')
    .set({ resize_status: resizeStatus, resize_attempts: resizeAttempts, updated_at: at })
    .where('stripe_subscription_id', '=', row.stripe_subscription_id).where('resize_status', '=', 'pending').execute();
  try {
    const request = ResizeMachineRequestSchema.safeParse({ serverType: row.resize_server_type });
    if (!deps.customerVps || !row.machine_id || !request.success) throw new Error('resize_unavailable');
    await deps.customerVps.resize({ machineId: row.machine_id, ...request.data });
    await record('done');
    return undefined;
  } catch (error: unknown) {
    if (resizeAttempts >= MAX_RESIZE_ATTEMPTS) {
      await record('failed');
      logEvent('ERROR', 'app_store.takeover_resize_failed', {
        clerkUserId: row.clerk_user_id ?? undefined, machineId: row.machine_id ?? undefined, serverType: row.resize_server_type ?? undefined,
        errorName: errorNameOf(error), alert: 'support',
      });
      return undefined;
    }
    logEvent('WARNING', 'app_store.takeover_resize_retry', { machineId: row.machine_id ?? undefined, errorName: errorNameOf(error) });
    await record('pending');
    return backoff(resizeAttempts, at);
  }
}

/** One bounded pass over queued conflicts. */
export async function runAppStoreConflictSweep(deps: AppStoreConflictSweepDeps): Promise<void> {
  const now = deps.now ?? (() => new Date());
  for (const row of await claim(deps.db, now())) {
    // Later rows wait while earlier ones are worked on: renew first, and skip a row another sweep took meanwhile.
    const at = now();
    let lease = await renewLease(deps.db, row, row.lease_until, new Date(at.getTime() + LEASE_MS));
    if (!lease) continue;
    const stripeDue = row.status !== 'done' && (row.status !== 'refund_failed' || row.refund_round < MAX_REFUND_ROUNDS);
    const stripe = stripeDue ? await settleWithStripe(deps, row, at) : undefined;
    let resizeNext: Date | undefined;
    if (row.resize_status === 'pending' && row.resize_server_type) {
      lease = await renewLease(deps.db, row, lease, new Date(now().getTime() + RESIZE_LEASE_MS));
      if (!lease) continue;
      resizeNext = await resizeUp(deps, row, at);
    }
    // Due again at the earliest of the two; null means at the next pass.
    const times = [stripe?.next, resizeNext].filter((value): value is Date | null => value !== undefined);
    const nextAttemptAt = times.length === 0 || times.includes(null)
      ? null : new Date(Math.min(...times.map((value) => (value as Date).getTime())));
    const written = await deps.db.executor.updateTable('app_store_stripe_conflicts')
      .set({ ...stripe?.update, attempts: row.attempts + 1, lease_until: null, next_attempt_at: nextAttemptAt, updated_at: at })
      .where('stripe_subscription_id', '=', row.stripe_subscription_id)
      .where('generation', '=', row.generation)
      .where('lease_until', '=', lease)
      .returning('stripe_subscription_id')
      .executeTakeFirst();
    // A refund webhook or a re-arm landed meanwhile: its state stands, and it made the row due again.
    if (!written) await releaseLease(deps.db, row, lease);
  }
}
