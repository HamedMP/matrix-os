import { sql } from 'kysely';
import { loadRuntimeCatalog } from '../billing.js';
import { errorNameOf, logEvent } from '../structured-log.js';
import type { AppStoreApiEnvironment } from './api-client.js';
import { appStoreApiEnvironment, fetchAppleSubscriptionState } from './apple-state.js';
import { settleClaimedAppStoreCredit, settleClaimedAppStoreSubscription } from './claim.js';
import { processAppStoreNotification, type AppStoreNotificationContext } from './notifications.js';
import { appStoreEnvironmentAllowed } from './sandbox.js';
import { ensureAppStoreAccountToken, lockAppStoreOwner } from './store.js';
import { applyAppleSubscriptionState, linkedAppStoreOwner } from './subscription-state.js';
import { transactionWithPages } from './support-pages.js';
import { AppStorePurchaseError } from './verifier.js';

/**
 * The safety net under notifications (spec 2796). Hourly: ask Apple about
 * every subscription in grace or billing retry, and every one still marked
 * active past its expiry (its last notification may never have arrived), and
 * retry Set App Account Token for Restore claims. Daily: backfill from
 * Apple's notification history, settle claims Restore left unsettled, alert
 * about purchases nobody claimed, and drop rows past retention.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const RECONCILE_BATCH = 500;
const TOKEN_SYNC_BATCH = 100;
/** Apple's longest billing grace period; access past it without Apple's word pages support. */
const OVERDUE_AFTER_MS = 3 * DAY_MS;
const HISTORY_WINDOW_MS = 26 * 60 * 60 * 1000;
const HISTORY_MAX_PAGES = 20;
const UNCLAIMED_ALERT_AFTER_MS = 7 * DAY_MS;
const UNCLAIMED_ALERT_BATCH = 50;
const SETTLE_BATCH = 100;
const NOTIFICATION_RETENTION_MS = 400 * DAY_MS;
const TOMBSTONE_RETENTION_MS = 365 * DAY_MS;

export type AppStoreWorkerContext = AppStoreNotificationContext;

export async function reconcileAppStoreSubscriptions(ctx: AppStoreWorkerContext): Promise<{
  checked: number;
  failed: number;
  tokensSynced: number;
}> {
  await ctx.db.ready;
  const now = ctx.now();
  // Every attempt stamps its row, so a row Apple keeps failing on goes to the
  // back instead of taking the batch from healthy ones; SKIP LOCKED keeps two
  // workers off the same rows.
  const due = ctx.db.executor.selectFrom('app_store_subscriptions').select('original_transaction_id')
    .where('clerk_user_id', 'is not', null)
    .where('environment', 'in', ['Production', 'Sandbox'])
    .where((eb) => eb.or([
      eb('status', 'in', ['grace_period', 'billing_retry']),
      eb.and([eb('status', '=', 'active'), eb('expires_at', '<', now)]),
    ]))
    .orderBy(sql`reconciled_at ASC NULLS FIRST`).orderBy('updated_at')
    .limit(RECONCILE_BATCH).forUpdate().skipLocked();
  const rows = await ctx.db.executor.updateTable('app_store_subscriptions').set({ reconciled_at: now })
    .where('original_transaction_id', 'in', due)
    .returning(['original_transaction_id', 'clerk_user_id', 'environment', 'expires_at']).execute();
  let failed = 0;
  for (const row of rows) {
    const owner = row.clerk_user_id;
    const environment = appStoreApiEnvironment(row.environment);
    if (!owner || !environment) continue;
    try {
      await reconcileOne(ctx, owner, row.original_transaction_id, environment);
    } catch (err: unknown) {
      failed += 1;
      const overdue = row.expires_at !== null && row.expires_at.getTime() + OVERDUE_AFTER_MS < now.getTime();
      // Access stays as stored: ending a paid plan needs Apple's word, not our outage.
      logEvent(overdue ? 'ERROR' : 'WARNING', overdue ? 'app_store.reconcile_overdue' : 'app_store.reconcile_failed', {
        clerkUserId: owner, originalTransactionId: row.original_transaction_id, errorName: errorNameOf(err),
        ...(overdue ? { alert: 'support' } : {}),
      });
    }
  }
  return { checked: rows.length, failed, tokensSynced: await syncClaimTokens(ctx) };
}

async function reconcileOne(ctx: AppStoreWorkerContext, owner: string, originalTransactionId: string, environment: AppStoreApiEnvironment) {
  const state = await fetchAppleSubscriptionState(ctx.purchases, environment, originalTransactionId);
  // Apple not knowing a plan we still grant is not a reason to keep granting it: it counts as a failure.
  if (!state) throw new AppStorePurchaseError('unavailable', 'app_store_subscription_unknown');
  await transactionWithPages(ctx.db, async (trx, pages) => {
    await lockAppStoreOwner(trx, owner);
    if (await linkedAppStoreOwner(trx, originalTransactionId) !== owner) return;
    if (!appStoreEnvironmentAllowed(state.transaction.environment, owner, ctx.purchases.config.sandboxAllowlist)) return;
    await applyAppleSubscriptionState(trx, { clerkUserId: owner, state, runtimeCatalog: loadRuntimeCatalog(ctx.env), pages, now: ctx.now() });
  });
}

/** Restore claims Apple has not yet tagged with the owner's token. */
async function syncClaimTokens(ctx: AppStoreWorkerContext): Promise<number> {
  const rows = await ctx.db.executor.selectFrom('app_store_subscriptions')
    .select(['original_transaction_id', 'clerk_user_id', 'environment'])
    .where('claimed_by', '=', 'restore').where('app_account_token_synced_at', 'is', null)
    .where('clerk_user_id', 'is not', null).where('environment', 'in', ['Production', 'Sandbox'])
    .orderBy('updated_at').limit(TOKEN_SYNC_BATCH).execute();
  let synced = 0;
  for (const row of rows) {
    const environment = appStoreApiEnvironment(row.environment);
    if (!row.clerk_user_id || !environment) continue;
    try {
      const appAccountToken = await ensureAppStoreAccountToken(ctx.db, row.clerk_user_id, ctx.now());
      await ctx.purchases.apiClient.setAppAccountToken({ environment, originalTransactionId: row.original_transaction_id, appAccountToken });
      await ctx.db.executor.updateTable('app_store_subscriptions').set({ app_account_token_synced_at: ctx.now() })
        .where('original_transaction_id', '=', row.original_transaction_id)
        .where('clerk_user_id', '=', row.clerk_user_id).execute();
      synced += 1;
    } catch (err: unknown) {
      logEvent('WARNING', 'app_store.set_app_account_token_failed', {
        clerkUserId: row.clerk_user_id, originalTransactionId: row.original_transaction_id, errorName: errorNameOf(err),
      });
    }
  }
  return synced;
}

export async function runDailyAppStoreJob(ctx: AppStoreWorkerContext): Promise<void> {
  await ctx.db.ready;
  await backfillNotifications(ctx);
  await settleUnsettledClaims(ctx);
  await alertUnclaimedPurchases(ctx);
  await dropExpiredRows(ctx);
}

/** Notifications Apple sent while we answered 5xx past its retries, or never reached us. */
async function backfillNotifications(ctx: AppStoreWorkerContext): Promise<void> {
  const environments: AppStoreApiEnvironment[] = ctx.purchases.config.sandboxAllowlist.size > 0
    ? ['Production', 'Sandbox'] : ['Production'];
  const endDate = ctx.now();
  const startDate = new Date(endDate.getTime() - HISTORY_WINDOW_MS);
  for (const environment of environments) {
    let paginationToken: string | undefined;
    for (let page = 0; page < HISTORY_MAX_PAGES; page += 1) {
      let result: { signedPayloads: string[]; paginationToken: string | null };
      try {
        result = await ctx.purchases.apiClient.getNotificationHistory({
          environment, startDate, endDate, onlyFailures: true, ...(paginationToken ? { paginationToken } : {}),
        });
      } catch (err: unknown) {
        logEvent('WARNING', 'app_store.notification_history_failed', { environment, errorName: errorNameOf(err) });
        break;
      }
      for (const signedPayload of result.signedPayloads) {
        try {
          await processAppStoreNotification(ctx, signedPayload);
        } catch (err: unknown) {
          logEvent('WARNING', 'app_store.notification_backfill_failed', { environment, errorName: errorNameOf(err) });
        }
      }
      if (!result.paginationToken) break;
      paginationToken = result.paginationToken;
      if (page === HISTORY_MAX_PAGES - 1) {
        // The rest waits for tomorrow's window to overlap it; a backlog this size needs a look.
        logEvent('ERROR', 'app_store.notification_history_truncated', { environment, pages: HISTORY_MAX_PAGES, alert: 'support' });
      }
    }
  }
}

/** Unclaimed notifications whose subscription or credit pack Restore has since claimed. */
async function settleUnsettledClaims(ctx: AppStoreWorkerContext): Promise<void> {
  const plans = await ctx.db.executor.selectFrom('app_store_notifications as n')
    .innerJoin('app_store_subscriptions as s', 's.original_transaction_id', 'n.original_transaction_id')
    .select(['s.original_transaction_id', 's.clerk_user_id', 's.environment'])
    .where('n.outcome', '=', 'unclaimed').where('s.clerk_user_id', 'is not', null)
    .groupBy(['s.original_transaction_id', 's.clerk_user_id', 's.environment'])
    .limit(SETTLE_BATCH).execute();
  const packs = await ctx.db.executor.selectFrom('app_store_notifications as n')
    .innerJoin('app_store_transactions as t', 't.transaction_id', 'n.transaction_id')
    .select(['t.transaction_id', 't.clerk_user_id', 't.environment'])
    .where('n.outcome', '=', 'unclaimed').where('t.kind', '=', 'credit').where('t.clerk_user_id', 'is not', null)
    .groupBy(['t.transaction_id', 't.clerk_user_id', 't.environment'])
    .limit(SETTLE_BATCH).execute();
  const claims = [
    ...plans.map((row) => ({ owner: row.clerk_user_id, id: row.original_transaction_id, environment: row.environment, kind: 'plan' as const })),
    ...packs.map((row) => ({ owner: row.clerk_user_id, id: row.transaction_id, environment: row.environment, kind: 'credit' as const })),
  ];
  for (const claim of claims) {
    const environment = appStoreApiEnvironment(claim.environment);
    if (!claim.owner || !environment) continue;
    try {
      if (claim.kind === 'plan') {
        await settleClaimedAppStoreSubscription(ctx, { clerkUserId: claim.owner, originalTransactionId: claim.id, environment });
      } else {
        await settleClaimedAppStoreCredit(ctx, { clerkUserId: claim.owner, transactionId: claim.id, environment });
      }
    } catch (err: unknown) {
      logEvent('WARNING', 'app_store.claim_settle_failed', {
        clerkUserId: claim.owner, originalTransactionId: claim.id, errorName: errorNameOf(err),
      });
    }
  }
}

/** A paying customer whose purchase nobody claimed for a week has no computer: support reaches out. */
async function alertUnclaimedPurchases(ctx: AppStoreWorkerContext): Promise<void> {
  const now = ctx.now();
  const cutoff = new Date(now.getTime() - UNCLAIMED_ALERT_AFTER_MS);
  // Least recently checked first, and each check is stamped: every purchase gets its turn.
  const rows = await ctx.db.executor.selectFrom('app_store_notifications')
    .select(['original_transaction_id', 'environment'])
    .where('outcome', '=', 'unclaimed').where('original_transaction_id', 'is not', null)
    .where('environment', 'in', ['Production', 'Sandbox'])
    .groupBy(['original_transaction_id', 'environment'])
    .having((eb) => eb.fn.min('received_at'), '<', cutoff)
    .orderBy(sql`max(unclaimed_checked_at) ASC NULLS FIRST`).orderBy(sql`min(received_at)`)
    .limit(UNCLAIMED_ALERT_BATCH).execute();
  for (const row of rows) {
    const environment = appStoreApiEnvironment(row.environment);
    if (!row.original_transaction_id || !environment) continue;
    await ctx.db.executor.updateTable('app_store_notifications').set({ unclaimed_checked_at: now })
      .where('original_transaction_id', '=', row.original_transaction_id).where('outcome', '=', 'unclaimed').execute();
    try {
      const state = await fetchAppleSubscriptionState(ctx.purchases, environment, row.original_transaction_id);
      if (state && state.status !== 'expired' && state.status !== 'revoked') {
        logEvent('ERROR', 'app_store.purchase_unclaimed', {
          originalTransactionId: row.original_transaction_id, environment, alert: 'support',
        });
      }
    } catch (err: unknown) {
      logEvent('WARNING', 'app_store.unclaimed_check_failed', {
        originalTransactionId: row.original_transaction_id, errorName: errorNameOf(err),
      });
    }
  }
}

async function dropExpiredRows(ctx: AppStoreWorkerContext): Promise<void> {
  const now = ctx.now().getTime();
  await ctx.db.executor.deleteFrom('app_store_notifications')
    .where('received_at', '<', new Date(now - NOTIFICATION_RETENTION_MS)).execute();
  const tombstoneCutoff = new Date(now - TOMBSTONE_RETENTION_MS);
  await ctx.db.executor.deleteFrom('app_store_subscriptions')
    .where('clerk_user_id', 'is', null).where('tombstoned_at', '<', tombstoneCutoff).execute();
  await ctx.db.executor.deleteFrom('app_store_transactions')
    .where('clerk_user_id', 'is', null).where('updated_at', '<', tombstoneCutoff)
    .where(sql<boolean>`NOT EXISTS (
      SELECT 1 FROM app_store_subscriptions s
      WHERE s.original_transaction_id = app_store_transactions.original_transaction_id
    )`).execute();
}
