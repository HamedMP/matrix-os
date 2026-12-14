import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import { loadRuntimeCatalog } from '../billing.js';
import { fulfillAppStoreTransaction } from './fulfillment.js';
import { appStoreFailure, appStoreRefusal, readAppStoreRequest, type AppStoreRouteContext } from './route-helpers.js';
import { appStoreEnvironmentAllowed } from './sandbox.js';
import { admitAppStoreRequest } from './store.js';

export const APP_STORE_TRANSACTIONS_PER_HOUR = 20;
export const MAX_SIGNED_TRANSACTION_LENGTH = 16 * 1024;

const TransactionRequestSchema = z.strictObject({
  signedTransaction: z.string().min(1).max(MAX_SIGNED_TRANSACTION_LENGTH),
  intentId: z.uuid().optional(),
});

/**
 * `POST /billing/app-store/transactions`: a purchase the app just made, or one
 * StoreKit redelivered. Never claims a purchase without a token: only Restore
 * counts as the owner's consent. The app finishes the transaction only after
 * `active`, `credited` or `already_processed`.
 */
export function registerAppStoreTransactionRoute(app: Hono, ctx: AppStoreRouteContext): void {
  app.post('/transactions', bodyLimit({ maxSize: 32 * 1024 }), async (c) => {
    const request = await readAppStoreRequest(ctx, c, TransactionRequestSchema);
    if (request instanceof Response) return request;
    const { owner, body } = request;
    const now = ctx.now();
    try {
      if (!await admitAppStoreRequest(ctx.db, {
        clerkUserId: owner, route: 'transactions', limitPerHour: APP_STORE_TRANSACTIONS_PER_HOUR, now,
      })) return appStoreRefusal(c, 'rate_limited');
      const transaction = await ctx.purchases.verifier.verifyTransaction(body.signedTransaction);
      if (!appStoreEnvironmentAllowed(transaction.environment, owner, ctx.purchases.config.sandboxAllowlist)) {
        return appStoreRefusal(c, 'invalid_purchase');
      }
      const { result } = await fulfillAppStoreTransaction(ctx.db, {
        clerkUserId: owner,
        transaction,
        ...(body.intentId ? { intentId: body.intentId } : {}),
        claim: false,
        now,
        runtimeCatalog: loadRuntimeCatalog(ctx.env),
        ...(ctx.credit ? { credit: ctx.credit } : {}),
      });
      switch (result) {
        case 'linked_to_another_account':
        case 'invalid_purchase':
        case 'billed_elsewhere':
          return appStoreRefusal(c, result);
        default:
          return c.json({ status: result }, 200);
      }
    } catch (err: unknown) {
      return appStoreFailure(c, 'transactions', err);
    }
  });
}
