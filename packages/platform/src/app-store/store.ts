import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';
import type { AppStoreRequestWindowsTable } from './tables.js';

/**
 * Owner-scoped App Store rows (spec 2796): the appAccountToken, the per-owner
 * lock every App Store write takes, and the Postgres rate limits.
 */

/** Serializes one owner's App Store writes inside the caller's transaction. */
export async function lockAppStoreOwner(trx: PlatformDB, clerkUserId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`app-store-owner:${clerkUserId}`}, 0))`.execute(trx.executor);
}

/** The owner's appAccountToken, created on first use (first writer wins). */
export async function ensureAppStoreAccountToken(db: PlatformDB, clerkUserId: string, now: Date): Promise<string> {
  await db.ready;
  await db.executor.insertInto('app_store_accounts').values({
    clerk_user_id: clerkUserId,
    app_account_token: randomUUID(),
    created_at: now,
  }).onConflict((oc) => oc.column('clerk_user_id').doNothing()).execute();
  const row = await db.executor.selectFrom('app_store_accounts').select('app_account_token')
    .where('clerk_user_id', '=', clerkUserId).executeTakeFirstOrThrow();
  return row.app_account_token;
}

export async function findAppStoreTokenOwner(db: PlatformDB, appAccountToken: string): Promise<string | undefined> {
  await db.ready;
  const row = await db.executor.selectFrom('app_store_accounts').select('clerk_user_id')
    .where('app_account_token', '=', appAccountToken).executeTakeFirst();
  return row?.clerk_user_id;
}

/**
 * The account an Apple purchase is linked to, read by its original
 * transaction, with the plan when it is a stored subscription. Undefined when
 * no account holds it; a null owner is a deleted account's tombstone. The
 * same rows decide the owner when a transaction is fulfilled.
 */
export async function findAppStorePurchaseLink(
  db: PlatformDB,
  originalTransactionId: string,
): Promise<{ clerkUserId: string | null; planSlug: string | null } | undefined> {
  await db.ready;
  const subscription = await db.executor.selectFrom('app_store_subscriptions').select(['clerk_user_id', 'plan_slug'])
    .where('original_transaction_id', '=', originalTransactionId).executeTakeFirst();
  if (subscription) return { clerkUserId: subscription.clerk_user_id, planSlug: subscription.plan_slug };
  const transaction = await db.executor.selectFrom('app_store_transactions').select('clerk_user_id')
    .where('original_transaction_id', '=', originalTransactionId).limit(1).executeTakeFirst();
  return transaction ? { clerkUserId: transaction.clerk_user_id, planSlug: null } : undefined;
}

const HOUR_MS = 60 * 60 * 1000;

/** Counts one request in the owner's current hour; false once the hour's limit is spent. */
export async function admitAppStoreRequest(db: PlatformDB, input: {
  clerkUserId: string;
  route: AppStoreRequestWindowsTable['route'];
  limitPerHour: number;
  now: Date;
}): Promise<boolean> {
  await db.ready;
  const windowStart = new Date(Math.floor(input.now.getTime() / HOUR_MS) * HOUR_MS);
  const row = await db.executor.insertInto('app_store_request_windows').values({
    clerk_user_id: input.clerkUserId,
    route: input.route,
    window_start: windowStart,
    request_count: 1,
  }).onConflict((oc) => oc.columns(['clerk_user_id', 'route', 'window_start']).doUpdateSet({
    request_count: sql<number>`app_store_request_windows.request_count + 1`,
  })).returning('request_count').executeTakeFirstOrThrow();
  return row.request_count <= input.limitPerHour;
}

/** Hourly cleanup: open intents past their expiry, and finished rate-limit windows. */
export async function sweepAppStoreRows(db: PlatformDB, now: Date): Promise<{ intentsExpired: number; windowsDeleted: number }> {
  await db.ready;
  const expired = await db.executor.updateTable('app_store_purchase_intents').set({ status: 'expired' })
    .where('status', '=', 'open').where('expires_at', '<=', now).executeTakeFirst();
  const deleted = await db.executor.deleteFrom('app_store_request_windows')
    .where('window_start', '<', new Date(now.getTime() - 2 * HOUR_MS)).executeTakeFirst();
  return { intentsExpired: Number(expired.numUpdatedRows), windowsDeleted: Number(deleted.numDeletedRows) };
}

/**
 * An App Store plan purchase the owner started that has not ended: Apple may
 * still charge for it (an Ask to Buy approval can take a day), so the free plan
 * waits for it as it waits for an open web checkout.
 */
export async function hasOutstandingAppStorePlanPurchase(db: PlatformDB, clerkUserId: string, at: Date): Promise<boolean> {
  const intent = await db.executor.selectFrom('app_store_purchase_intents').select('intent_id')
    .where('clerk_user_id', '=', clerkUserId).where('kind', '=', 'plan')
    .where('status', '=', 'open').where('expires_at', '>', at)
    .limit(1).executeTakeFirst();
  return intent !== undefined;
}
