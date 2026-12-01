import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';
import type { StripeBillingClient } from '../billing/stripe-client.js';
import { createStripeBillingClient } from '../stripe-billing.js';
import { resolveCheckoutAttempt } from '../database/checkout-attempts.js';
import { freeOwnerPredicate, ownerOnFreePlan } from './free-checkout-guard.js';
import {
  enqueueCheckoutCompensation, freeOwnerSince, freeOwnerSinceSql, retireFreeOwnerCheckoutAttempt, runCheckoutCompensations,
} from './free-owner-compensation.js';

export { retireFreeOwnerCheckoutAttempt };

/**
 * ENG-520 launch guard, layer 2 (review P1): free to paid upgrade (ENG-606)
 * does not exist, so a free owner's open paid Checkout sessions are expired in
 * Stripe, after free admission commits and from a bounded sweep that also
 * covers owners admitted before the guard shipped. A session Stripe reports
 * complete is queued for compensation (free-owner-compensation.ts) in the same
 * transaction that retires its attempt. Stripe is never called inside a
 * database transaction; expiry tolerates sessions already expired or complete.
 */

const SWEEP_BATCH = 25;
const SESSIONS_PER_OWNER = 20;
const SWEEP_INTERVAL_MS = 5 * 60_000;

// Ordinary free-owner compensation must leave a claimed upgrade to its own
// settlement and migration workflow. A failed move explicitly queues a refund.
const notUpgradeCheckout = sql<boolean>`NOT EXISTS (
  SELECT 1 FROM free_upgrades
  WHERE free_upgrades.id = billing_checkout_attempts.id
    AND free_upgrades.clerk_user_id = billing_checkout_attempts.clerk_user_id
    AND free_upgrades.state NOT IN ('held', 'abandoned', 'source_retired')
)`;

export interface FreeOwnerBillingDeps {
  db: PlatformDB;
  stripe: Pick<StripeBillingClient, 'expireCheckoutSession' | 'compensateFreeOwnerCheckout'>;
  now?: () => Date;
  captureEvent?: (event: string, options?: { properties?: Record<string, string | number | boolean | undefined> }) => void;
}

function errorKind(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/** Expires every open Checkout session of a free owner. Returns how many still need a retry. */
export async function expireOpenCheckoutsForFreeOwner(deps: FreeOwnerBillingDeps, clerkUserId: string): Promise<number> {
  const expire = deps.stripe.expireCheckoutSession?.bind(deps.stripe);
  if (!expire) return 0;
  if (!await ownerOnFreePlan(deps.db, clerkUserId)) return 0;
  const now = deps.now ?? (() => new Date());
  const attempts = await deps.db.executor.selectFrom('billing_checkout_attempts').select(['id', 'stripe_session_id', 'created_at'])
    .where('clerk_user_id', '=', clerkUserId)
    .where('status', 'in', ['creating', 'open'])
    .where('stripe_session_id', 'is not', null)
    .where(notUpgradeCheckout)
    .limit(SESSIONS_PER_OWNER)
    .execute();
  let pending = 0;
  for (const { id: attemptId, stripe_session_id: sessionId, created_at: createdAt } of attempts) {
    if (!sessionId) continue;
    let session: Awaited<ReturnType<typeof expire>>;
    try {
      session = await expire(sessionId);
    } catch (error: unknown) {
      // The attempt stays open; the next sweep retries.
      console.warn('[billing] free owner checkout expiry failed:', errorKind(error));
      pending += 1;
      continue;
    }
    if (session.clerkUserId && session.clerkUserId !== clerkUserId) {
      console.error('[billing] free owner checkout expiry skipped: session owner mismatch');
      continue;
    }
    if (session.status === 'open') {
      pending += 1;
      continue;
    }
    const at = now().toISOString();
    if (session.status === 'expired') {
      await retireFreeOwnerCheckoutAttempt(deps.db, sessionId, 'expired', at);
      continue;
    }
    // Complete: it was paid. Queue its compensation before the attempt stops
    // looking open, in one transaction, so a webhook handled before this guard
    // shipped still leads to a refund.
    const since = await freeOwnerSince(deps.db, clerkUserId);
    if (!since) continue;
    await deps.db.transaction(async (trx) => {
      await queueSweptCheckout(trx, { sessionId, attemptId, createdAt, since, at });
      // Opened before free admission: Stripe's completion time decides (the
      // compensation sweep), so until then the attempt stands as paid.
      if (Date.parse(createdAt) < since.getTime()) await resolveCheckoutAttempt(trx, sessionId, 'paid', at, true);
    });
  }
  return pending;
}

/**
 * Queues a checkout the sweep found paid, inside the caller's transaction.
 * The free admission time travels with it: the compensation verifies in
 * Stripe that the checkout completed at or after it before changing anything.
 * One opened while free completed while free, so it is retired at once.
 */
async function queueSweptCheckout(trx: PlatformDB, input: {
  sessionId: string; attemptId: string; createdAt: string; since: Date; at: string;
}): Promise<void> {
  await enqueueCheckoutCompensation(trx, {
    stripeSessionId: input.sessionId, checkoutAttemptId: input.attemptId, stripeSubscriptionId: null, at: input.at,
    completedAfter: input.since,
  });
  if (Date.parse(input.createdAt) >= input.since.getTime()) {
    await retireFreeOwnerCheckoutAttempt(trx, input.sessionId, 'abandoned', input.at, true);
  }
}

/**
 * A checkout this owner paid while already free whose webhook was handled
 * before the guard shipped (the attempt is `paid`): queue its compensation.
 * Candidates were opened while free, or resolved (by the webhook, after
 * Stripe completed them) at or after free admission: a link opened before
 * joining free can still be paid after. Purchases resolved before admission
 * completed before it, so legitimate history is never queued.
 */
async function queuePaidCheckoutsOfFreeOwners(db: PlatformDB, at: Date): Promise<void> {
  const paid = await db.executor.selectFrom('billing_checkout_attempts')
    .select(['id', 'clerk_user_id', 'stripe_session_id', 'created_at'])
    .where('status', '=', 'paid')
    .where('stripe_session_id', 'is not', null)
    .where(notUpgradeCheckout)
    .where(freeOwnerPredicate(sql.ref('billing_checkout_attempts.clerk_user_id')))
    .where((eb) => eb.not(eb.exists(eb.selectFrom('billing_free_owner_compensations')
      .select('billing_free_owner_compensations.stripe_checkout_session_id')
      .whereRef('billing_free_owner_compensations.stripe_checkout_session_id', '=', 'billing_checkout_attempts.stripe_session_id'))))
    // Filtered before the limit so older real purchases never starve blocked ones.
    .where((eb) => {
      const since = freeOwnerSinceSql(sql.ref('billing_checkout_attempts.clerk_user_id'));
      return eb.or([
        sql<boolean>`billing_checkout_attempts.created_at::timestamptz >= ${since}`,
        eb('billing_checkout_attempts.resolved_at', 'is', null),
        sql<boolean>`billing_checkout_attempts.resolved_at::timestamptz >= ${since}`,
      ]);
    })
    .orderBy('billing_checkout_attempts.created_at')
    .limit(SWEEP_BATCH)
    .execute();
  const atIso = at.toISOString();
  for (const attempt of paid) {
    if (!attempt.stripe_session_id) continue;
    const since = await freeOwnerSince(db, attempt.clerk_user_id);
    if (!since) continue;
    const sessionId = attempt.stripe_session_id;
    await db.transaction((trx) => queueSweptCheckout(trx, {
      sessionId, attemptId: attempt.id, createdAt: attempt.created_at, since, at: atIso,
    }));
  }
}

/** One bounded pass: expire free owners' open sessions, queue paid blocked checkouts, then compensate. */
export async function runFreeOwnerBillingSweep(deps: FreeOwnerBillingDeps): Promise<void> {
  const at = (deps.now ?? (() => new Date()))();
  const owners = await deps.db.executor.selectFrom('billing_checkout_attempts').select('clerk_user_id').distinct()
    .where('status', 'in', ['creating', 'open'])
    .where('stripe_session_id', 'is not', null)
    .where(notUpgradeCheckout)
    .where(freeOwnerPredicate(sql.ref('billing_checkout_attempts.clerk_user_id')))
    .limit(SWEEP_BATCH)
    .execute();
  for (const { clerk_user_id: owner } of owners) {
    try {
      await expireOpenCheckoutsForFreeOwner(deps, owner);
    } catch (error: unknown) {
      console.warn('[billing] free owner checkout sweep failed for one owner:', errorKind(error));
    }
  }
  await queuePaidCheckoutsOfFreeOwners(deps.db, at);
  await runCheckoutCompensations(deps);
}

/** Background worker: runs at start and every few minutes; the returned function stops it and waits for the pass. */
export function startFreeOwnerBillingSweep(deps: FreeOwnerBillingDeps, intervalMs = SWEEP_INTERVAL_MS): () => Promise<void> {
  let pending: Promise<void> | undefined;
  let closed = false;
  function tick() {
    if (closed || pending) return;
    pending = runFreeOwnerBillingSweep(deps).catch((error: unknown) => {
      console.warn('[billing] free owner billing sweep unavailable:', errorKind(error));
    }).finally(() => { pending = undefined; });
  }
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  tick();
  return async () => { closed = true; clearInterval(timer); await pending; };
}

/**
 * Startup composition: with Stripe configured, the post-admission expiry hook
 * for free signup and (when this process runs background workers) the sweep.
 */
export function createFreeOwnerBillingRuntime(input: {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  backgroundWorkersEnabled: boolean;
}): { afterAdmitted?: (clerkUserId: string) => Promise<unknown>; stop: () => Promise<void> } {
  if (!input.env.STRIPE_SECRET_KEY) return { stop: async () => undefined };
  const deps = { db: input.db, stripe: createStripeBillingClient({ secretKey: input.env.STRIPE_SECRET_KEY }) };
  const stop = input.backgroundWorkersEnabled ? startFreeOwnerBillingSweep(deps) : async () => undefined;
  return { afterAdmitted: (clerkUserId) => expireOpenCheckoutsForFreeOwner(deps, clerkUserId), stop };
}
