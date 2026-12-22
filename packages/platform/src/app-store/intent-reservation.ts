import { randomUUID } from 'node:crypto';
import type { MatrixAppStoreErrorCode, MatrixAppStoreIntentRequest } from '@matrix-os/contracts';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import type { PlatformDB } from '../db.js';
import { ownerOnFreePlan } from '../free-tier/free-checkout-guard.js';
import { liveAppStorePlan, stripeBillsOwner } from './double-billing.js';
import { findAppStorePurchaseLink, lockAppStoreOwner } from './store.js';

/** How long an intent waits for its purchase: Apple's Ask to Buy request also lasts 24 hours. */
export const APP_STORE_INTENT_LIFETIME_MS = 24 * 60 * 60 * 1000;

type PlanRequest = Extract<MatrixAppStoreIntentRequest, { kind: 'plan' }>;

/**
 * Reserves the owner's one outstanding plan purchase (spec 2796 double-billing
 * guards). Two devices on different Apple IDs would otherwise both be sent to
 * Apple before either purchase is recorded, and Apple would charge twice. The
 * checks and the insert run in one transaction under the App Store owner lock,
 * then the account-deletion and billing owner locks: the order a purchase's
 * Stripe takeover takes them, while Free admission and web checkout take only
 * the second pair, so no two paths wait on each other in opposite orders. A
 * partial unique index backs it. The device that holds the outstanding intent
 * may replace it by naming it (for the same Apple ID that is a change inside
 * one subscription group, not a second subscription); the replaced one stays
 * on record, because its purchase may still arrive, and giving the new one back
 * reopens it (`releaseAppStorePlanIntent`). See `takeOverOutstanding` for what
 * the device may name.
 */
export async function reserveAppStorePlanIntent(db: PlatformDB, input: {
  clerkUserId: string;
  request: PlanRequest;
  productId: string;
  now: Date;
}): Promise<{ intentId: string } | { refusal: MatrixAppStoreErrorCode }> {
  const { clerkUserId: owner, request, now } = input;
  return db.transaction(async (trx) => {
    await lockAppStoreOwner(trx, owner);
    return withAccountDeletionOwnerLock(trx, owner, async (locked, admission) => {
      if (!admission.newWorkAllowed) return { refusal: 'unavailable' as const };
      const refusal = await planRefusal(locked, owner, request, now);
      if (refusal) return { refusal };
      // Lapsed intents stop holding the place here as well as in the hourly sweep.
      await locked.executor.updateTable('app_store_purchase_intents').set({ status: 'expired' })
        .where('clerk_user_id', '=', owner).where('kind', '=', 'plan')
        .where('status', '=', 'open').where('expires_at', '<=', now).execute();
      const outstanding = await locked.executor.selectFrom('app_store_purchase_intents').select('intent_id')
        .where('clerk_user_id', '=', owner).where('kind', '=', 'plan').where('status', '=', 'open')
        .executeTakeFirst();
      if (outstanding && !await takeOverOutstanding(locked, owner, outstanding.intent_id, request)) {
        return { refusal: 'purchase_in_progress' as const };
      }
      const named = request.replacesIntentId
        ? await locked.executor.selectFrom('app_store_purchase_intents').select('intent_id')
          .where('intent_id', '=', request.replacesIntentId).where('clerk_user_id', '=', owner).where('kind', '=', 'plan')
          .executeTakeFirst()
        : undefined;
      const intentId = randomUUID();
      const inserted = await locked.executor.insertInto('app_store_purchase_intents').values({
        intent_id: intentId,
        clerk_user_id: owner,
        kind: 'plan',
        product_id: input.productId,
        plan_slug: request.planSlug,
        region_slug: request.regionSlug,
        credit_pack: null,
        replaces_intent_id: named?.intent_id ?? null,
        created_at: now,
        expires_at: new Date(now.getTime() + APP_STORE_INTENT_LIFETIME_MS),
      }).onConflict((oc) => oc.column('clerk_user_id').where('kind', '=', 'plan').where('status', '=', 'open').doNothing())
        .returning('intent_id').executeTakeFirst();
      return inserted ? { intentId } : { refusal: 'purchase_in_progress' as const };
    });
  });
}

/** How far back a chain of replacements is followed; a device makes a handful a day at most. */
const MAX_REPLACEMENT_CHAIN = 10;

/** The intents `intentId` replaced, newest first: the hold walks back along them. */
async function replacedChain(trx: PlatformDB, owner: string, intentId: string) {
  const chain: Array<{ intent_id: string; status: string; expires_at: Date }> = [];
  let next: string | null = intentId;
  while (next && chain.length < MAX_REPLACEMENT_CHAIN) {
    const row = await trx.executor.selectFrom('app_store_purchase_intents')
      .select(['intent_id', 'status', 'expires_at', 'replaces_intent_id'])
      .where('intent_id', '=', next).where('clerk_user_id', '=', owner).where('kind', '=', 'plan')
      .executeTakeFirst();
    if (!row) break;
    chain.push(row);
    next = row.replaces_intent_id;
  }
  return chain;
}

/**
 * Whether the device that names `replacesIntentId` holds the outstanding
 * intent, and if so ends it. It holds it when it names it, or when one answer
 * on the way did not reach it:
 *
 * - The outstanding intent replaced the one named: the device never heard of
 *   it, so StoreKit never saw it. It is given back.
 * - The one named was given back and reopened the outstanding one: the device
 *   missed that answer. The outstanding one is replaced, since its purchase
 *   can still arrive.
 *
 * A device that names nothing, or an intent outside this chain, is another
 * device. `replacedNotBought` gives the named intent back instead of replacing
 * it: StoreKit proved nothing was bought with it.
 */
async function takeOverOutstanding(trx: PlatformDB, owner: string, outstanding: string, request: PlanRequest): Promise<boolean> {
  const named = request.replacesIntentId;
  if (!named) return false;
  const setStatus = (intentId: string, status: 'replaced' | 'released', from: 'open' | 'replaced') =>
    trx.executor.updateTable('app_store_purchase_intents').set({ status })
      .where('intent_id', '=', intentId).where('status', '=', from).execute();
  if (outstanding === named) {
    await setStatus(outstanding, request.replacedNotBought ? 'released' : 'replaced', 'open');
    return true;
  }
  if ((await replacedChain(trx, owner, outstanding)).some((intent) => intent.intent_id === named)) {
    await setStatus(outstanding, 'released', 'open');
    if (request.replacedNotBought) await setStatus(named, 'released', 'replaced');
    return true;
  }
  if ((await replacedChain(trx, owner, named)).some((intent) => intent.intent_id === outstanding)) {
    await setStatus(outstanding, 'replaced', 'open');
    return true;
  }
  return false;
}

/** The checks web checkout makes, read under the owner locks so Free admission and checkout cannot slip between them. */
async function planRefusal(trx: PlatformDB, owner: string, request: PlanRequest, now: Date): Promise<MatrixAppStoreErrorCode | null> {
  if (await ownerOnFreePlan(trx, owner)) return 'free_upgrade_unavailable';
  if (await stripeBillsOwner(trx, owner, now)) return 'billed_elsewhere';
  // A change names the subscription StoreKit holds on this device. When it pays
  // for another account, Apple would change that account's plan, not this one's.
  const changed = request.originalTransactionId ? await findAppStorePurchaseLink(trx, request.originalTransactionId) : undefined;
  if (changed && changed.clerkUserId !== owner) return 'linked_to_another_account';
  // One App Store plan per owner. Another Apple ID on the device would start a
  // second subscription that Apple charges and we cannot refund, so only a change
  // of the subscription they already have goes ahead.
  const appStorePlan = await liveAppStorePlan(trx, owner);
  if (appStorePlan && appStorePlan.originalTransactionId !== request.originalTransactionId) return 'billed_by_app_store';
  // Past that check, `changed` is the live plan's subscription: its own plan is nothing to buy.
  if (appStorePlan && changed?.planSlug === request.planSlug) return 'billed_by_app_store';
  return null;
}

/**
 * Once the outstanding intent ends without its purchase holding the place
 * (given back, or charged and refused), the newest intent it replaced whose
 * purchase can still arrive holds it again. Walking back from `replaced`, an
 * intent given back before is passed over, and one that arrived (`fulfilled`,
 * `refused`) or lapsed ends the walk: when one lapsed the older ones have too,
 * since each lasts 24 hours from its own start. Runs under the owner lock.
 */
export async function reopenReplacedAppStoreIntent(trx: PlatformDB, input: {
  clerkUserId: string;
  replaced: string | null;
  now: Date;
}): Promise<string | null> {
  const chain = input.replaced ? await replacedChain(trx, input.clerkUserId, input.replaced) : [];
  const holder = chain.find((intent) => intent.status !== 'released');
  if (!holder || holder.status !== 'replaced' || holder.expires_at <= input.now) return null;
  await trx.executor.updateTable('app_store_purchase_intents').set({ status: 'open' })
    .where('intent_id', '=', holder.intent_id).where('status', '=', 'replaced').execute();
  return holder.intent_id;
}

/** Gives back an intent StoreKit proved was not bought; see `reopenReplacedAppStoreIntent`. */
export async function releaseAppStorePlanIntent(db: PlatformDB, input: {
  clerkUserId: string;
  intentId: string;
  now: Date;
}): Promise<{ released: boolean; reopenedIntentId: string | null }> {
  const { clerkUserId: owner } = input;
  return db.transaction(async (trx) => {
    await lockAppStoreOwner(trx, owner);
    const released = await trx.executor.updateTable('app_store_purchase_intents').set({ status: 'released' })
      .where('intent_id', '=', input.intentId).where('clerk_user_id', '=', owner)
      .where('kind', '=', 'plan').where('status', '=', 'open')
      .returning('replaces_intent_id').executeTakeFirst();
    if (!released) return { released: false, reopenedIntentId: null };
    const reopenedIntentId = await reopenReplacedAppStoreIntent(trx, { clerkUserId: owner, replaced: released.replaces_intent_id, now: input.now });
    return { released: true, reopenedIntentId };
  });
}
