import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  MatrixAppStoreRestoreRequestSchema,
  type MatrixAppStoreRestoreResult,
} from '@matrix-os/contracts';
import { loadRuntimeCatalog } from '../billing.js';
import { errorNameOf, logEvent } from '../structured-log.js';
import { appStoreApiEnvironment } from './apple-state.js';
import { settleClaimedAppStoreSubscription } from './claim.js';
import { fulfillAppStoreTransaction } from './fulfillment.js';
import { appStoreFailure, appStoreRefusal, readAppStoreRequest, type AppStoreRouteContext } from './route-helpers.js';
import { appStoreEnvironmentAllowed } from './sandbox.js';
import { admitAppStoreRequest, ensureAppStoreAccountToken } from './store.js';
import { AppStorePurchaseError, type VerifiedAppStoreTransaction } from './verifier.js';

export const APP_STORE_RESTORES_PER_HOUR = 10;
type RestoreCount = keyof MatrixAppStoreRestoreResult;

/**
 * `POST /billing/app-store/restore`: the owner's current entitlements and
 * unfinished transactions. Purchases already tied to this account apply. One
 * with no account yet counts as `unclaimed` and nothing about it is stored:
 * the app names the signed-in account and asks, and only a yes sends Restore
 * again with `claim`; the first owner to claim it keeps it. A charge this
 * account could not take counts as `notApplied`, for support. Answers counts
 * only, never which account holds a purchase. Each item stands alone: one that
 * cannot be applied now (Apple unreachable, a credit pack with no computer yet)
 * counts as `pending` and the rest still restore.
 */
export function registerAppStoreRestoreRoute(app: Hono, ctx: AppStoreRouteContext): void {
  app.post('/restore', bodyLimit({ maxSize: 384 * 1024 }), async (c) => {
    const request = await readAppStoreRequest(ctx, c, MatrixAppStoreRestoreRequestSchema);
    if (request instanceof Response) return request;
    const { owner, body } = request;
    const now = ctx.now();
    try {
      if (!await admitAppStoreRequest(ctx.db, {
        clerkUserId: owner, route: 'restore', limitPerHour: APP_STORE_RESTORES_PER_HOUR, now,
      })) return appStoreRefusal(c, 'rate_limited');
    } catch (err: unknown) {
      return appStoreFailure(c, 'restore', err);
    }
    const counts: MatrixAppStoreRestoreResult = {
      restored: 0, linkedElsewhere: 0, nothingFound: 0, pending: 0, notApplied: 0, unclaimed: 0,
    };
    const claimedSubscriptions: VerifiedAppStoreTransaction[] = [];
    const seen = new Set<string>();
    try {
      for (const signed of body.signedTransactions) {
        const item = await restoreOne(ctx, owner, signed, seen, now, body.claim === true);
        if (item.count) counts[item.count] += 1;
        if (item.claimedSubscription) claimedSubscriptions.push(item.claimedSubscription);
      }
    } finally {
      // Claims commit one by one, so each one already made is settled and gets its token at Apple.
      await settleClaims(ctx, owner, claimedSubscriptions);
      await syncClaimedTokens(ctx, owner, claimedSubscriptions, now);
    }
    return c.json(counts, 200);
  });
}

async function restoreOne(
  ctx: AppStoreRouteContext,
  owner: string,
  signed: string,
  seen: Set<string>,
  now: Date,
  claim: boolean,
): Promise<{ count: RestoreCount | null; claimedSubscription?: VerifiedAppStoreTransaction }> {
  let transaction: VerifiedAppStoreTransaction;
  try {
    transaction = await ctx.purchases.verifier.verifyTransaction(signed);
  } catch (err: unknown) {
    if (err instanceof AppStorePurchaseError && err.code === 'invalid_purchase') return { count: 'nothingFound' };
    logRestoreItemFailure(owner, undefined, err);
    return { count: 'pending' };
  }
  if (seen.has(transaction.transactionId)) return { count: null };
  seen.add(transaction.transactionId);
  if (!appStoreEnvironmentAllowed(transaction.environment, owner, ctx.purchases.config.sandboxAllowlist)) {
    return { count: 'nothingFound' };
  }
  try {
    const { result, claimed, notApplied } = await fulfillAppStoreTransaction(ctx.db, {
      clerkUserId: owner,
      transaction,
      claim,
      now,
      runtimeCatalog: loadRuntimeCatalog(ctx.env),
      ...(ctx.credit ? { credit: ctx.credit } : {}),
    });
    const count: RestoreCount = result === 'linked_to_another_account' ? 'linkedElsewhere'
      : result === 'invalid_purchase' ? 'nothingFound'
        : result === 'unclaimed' ? 'unclaimed'
          : notApplied ? 'notApplied'
            : 'restored';
    return claimed && transaction.product.kind === 'plan' ? { count, claimedSubscription: transaction } : { count };
  } catch (err: unknown) {
    logRestoreItemFailure(owner, transaction.originalTransactionId, err);
    return { count: 'pending' };
  }
}

function logRestoreItemFailure(owner: string, originalTransactionId: string | undefined, err: unknown): void {
  // `unavailable` is expected (Apple down, credit with no computer yet); anything else is a fault.
  const expected = err instanceof AppStorePurchaseError;
  logEvent(expected ? 'WARNING' : 'ERROR', 'app_store.restore_item_failed', {
    clerkUserId: owner,
    ...(originalTransactionId ? { originalTransactionId } : {}),
    errorName: errorNameOf(err),
  });
}

/** Best effort: the daily job settles any claim this leaves unsettled. */
async function settleClaims(ctx: AppStoreRouteContext, owner: string, claimed: VerifiedAppStoreTransaction[]): Promise<void> {
  for (const transaction of claimed) {
    const environment = appStoreApiEnvironment(transaction.environment);
    if (!environment) continue;
    try {
      await settleClaimedAppStoreSubscription(ctx, {
        clerkUserId: owner, originalTransactionId: transaction.originalTransactionId, environment,
      });
    } catch (err: unknown) {
      logEvent('WARNING', 'app_store.claim_settle_failed', {
        clerkUserId: owner, originalTransactionId: transaction.originalTransactionId, errorName: errorNameOf(err),
      });
    }
  }
}

/**
 * After the claims commit, ask Apple to put the owner's token on each claimed
 * subscription so later renewals carry it. A failure leaves the claim in
 * place: our link is the source of truth and the reconciler retries.
 */
async function syncClaimedTokens(
  ctx: AppStoreRouteContext,
  owner: string,
  claimed: VerifiedAppStoreTransaction[],
  now: Date,
): Promise<void> {
  if (claimed.length === 0) return;
  try {
    const appAccountToken = await ensureAppStoreAccountToken(ctx.db, owner, now);
    for (const transaction of claimed) {
      if (transaction.environment !== 'Production' && transaction.environment !== 'Sandbox') continue;
      try {
        await ctx.purchases.apiClient.setAppAccountToken({
          environment: transaction.environment,
          originalTransactionId: transaction.originalTransactionId,
          appAccountToken,
        });
        await ctx.db.executor.updateTable('app_store_subscriptions').set({ app_account_token_synced_at: ctx.now() })
          .where('original_transaction_id', '=', transaction.originalTransactionId)
          .where('clerk_user_id', '=', owner).execute();
      } catch (err: unknown) {
        logEvent('WARNING', 'app_store.set_app_account_token_failed', {
          clerkUserId: owner, originalTransactionId: transaction.originalTransactionId, errorName: errorNameOf(err),
        });
      }
    }
  } catch (err: unknown) {
    logEvent('WARNING', 'app_store.claimed_token_sync_failed', { clerkUserId: owner, errorName: errorNameOf(err) });
  }
}
