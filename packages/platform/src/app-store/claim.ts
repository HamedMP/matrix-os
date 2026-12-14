import { loadRuntimeCatalog } from '../billing.js';
import type { PlatformDB } from '../db.js';
import type { AppStoreApiEnvironment } from './api-client.js';
import { fetchAppleSubscriptionState, fetchAppleTransaction } from './apple-state.js';
import { applyCreditState, type AppStoreNotificationContext } from './notifications.js';
import { appStoreEnvironmentAllowed } from './sandbox.js';
import { lockAppStoreOwner } from './store.js';
import { applyAppleSubscriptionState, linkedAppStoreOwner } from './subscription-state.js';
import { transactionWithPages } from './support-pages.js';
import type { AppStoreEnvironment } from './tables.js';

/**
 * After Restore claims a purchase that had no owner (spec 2796): apply the
 * state Apple holds now, as a notification would, and mark the notifications
 * stored as `unclaimed` for it applied. Apple runs first, the write under the
 * owner's lock; a claim that moved on is left alone, and a sandbox purchase
 * never reaches a real account (nor a real one a test account).
 */
export async function settleClaimedAppStoreSubscription(ctx: AppStoreNotificationContext, input: {
  clerkUserId: string;
  originalTransactionId: string;
  environment: AppStoreApiEnvironment;
}): Promise<void> {
  const state = await fetchAppleSubscriptionState(ctx.purchases, input.environment, input.originalTransactionId);
  const now = ctx.now();
  await transactionWithPages(ctx.db, async (trx, pages) => {
    await lockAppStoreOwner(trx, input.clerkUserId);
    if (await linkedAppStoreOwner(trx, input.originalTransactionId) !== input.clerkUserId) return;
    const allowed = allowedFor(ctx, input.environment, input.clerkUserId);
    if (state && allowed) {
      await applyAppleSubscriptionState(trx, {
        clerkUserId: input.clerkUserId, state, runtimeCatalog: loadRuntimeCatalog(ctx.env), pages, now,
      });
    }
    await settleNotifications(trx, 'original_transaction_id', input.originalTransactionId, allowed, now);
  });
}

/** The credit pack counterpart: a refund stored unclaimed is applied once Restore has granted the pack. */
export async function settleClaimedAppStoreCredit(ctx: AppStoreNotificationContext, input: {
  clerkUserId: string;
  transactionId: string;
  environment: AppStoreApiEnvironment;
}): Promise<void> {
  const transaction = await fetchAppleTransaction(ctx.purchases, input.environment, input.transactionId);
  const now = ctx.now();
  await ctx.db.transaction(async (trx) => {
    await lockAppStoreOwner(trx, input.clerkUserId);
    if (await linkedAppStoreOwner(trx, transaction.originalTransactionId) !== input.clerkUserId) return;
    const allowed = allowedFor(ctx, input.environment, input.clerkUserId);
    if (allowed) await applyCreditState(trx, ctx, input.clerkUserId, transaction, now);
    await settleNotifications(trx, 'transaction_id', input.transactionId, allowed, now);
  });
}

function allowedFor(ctx: AppStoreNotificationContext, environment: AppStoreEnvironment, owner: string): boolean {
  return appStoreEnvironmentAllowed(environment, owner, ctx.purchases.config.sandboxAllowlist);
}

async function settleNotifications(
  trx: PlatformDB, column: 'original_transaction_id' | 'transaction_id', id: string, applied: boolean, now: Date,
): Promise<void> {
  await trx.executor.updateTable('app_store_notifications').set({ outcome: applied ? 'applied' : 'refused', processed_at: now })
    .where(column, '=', id).where('outcome', '=', 'unclaimed').execute();
}
