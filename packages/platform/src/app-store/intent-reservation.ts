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
 * on record, because its purchase may still arrive.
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
      if (outstanding) {
        if (outstanding.intent_id !== request.replacesIntentId) return { refusal: 'purchase_in_progress' as const };
        await locked.executor.updateTable('app_store_purchase_intents').set({ status: 'replaced' })
          .where('intent_id', '=', outstanding.intent_id).execute();
      }
      const intentId = randomUUID();
      const inserted = await locked.executor.insertInto('app_store_purchase_intents').values({
        intent_id: intentId,
        clerk_user_id: owner,
        kind: 'plan',
        product_id: input.productId,
        plan_slug: request.planSlug,
        region_slug: request.regionSlug,
        credit_pack: null,
        created_at: now,
        expires_at: new Date(now.getTime() + APP_STORE_INTENT_LIFETIME_MS),
      }).onConflict((oc) => oc.column('clerk_user_id').where('kind', '=', 'plan').where('status', '=', 'open').doNothing())
        .returning('intent_id').executeTakeFirst();
      return inserted ? { intentId } : { refusal: 'purchase_in_progress' as const };
    });
  });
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

/** Gives the place back for an intent StoreKit proved was not bought; true when it was outstanding. */
export async function releaseAppStorePlanIntent(db: PlatformDB, input: { clerkUserId: string; intentId: string }): Promise<boolean> {
  return db.transaction(async (trx) => {
    await lockAppStoreOwner(trx, input.clerkUserId);
    const released = await trx.executor.updateTable('app_store_purchase_intents').set({ status: 'released' })
      .where('intent_id', '=', input.intentId).where('clerk_user_id', '=', input.clerkUserId)
      .where('kind', '=', 'plan').where('status', '=', 'open')
      .returning('intent_id').executeTakeFirst();
    return released !== undefined;
  });
}
