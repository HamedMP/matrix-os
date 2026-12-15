import type { PlatformDB } from '../db.js';

/**
 * Account deletion (spec 2796): the owner's App Store rows go with the
 * account. A subscription keeps only an owner-less tombstone (kept one year)
 * and transactions lose their owner, so Apple's later notifications for them
 * are recorded and ignored and a pack is never granted twice. A Stripe
 * conflict loses its owner and its resize but still refunds. A computer's
 * environment tag goes; account deletion removes the computer. Runs inside
 * `eraseOwnerPlatformData`'s transaction, before the funded AI rows.
 */
export async function eraseAppStoreOwner(trx: PlatformDB, owner: string, now: Date): Promise<void> {
  await trx.executor.updateTable('app_store_subscriptions').set({
    clerk_user_id: null, tombstoned_at: now, region_slug: null, app_account_token_synced_at: null, updated_at: now,
  }).where('clerk_user_id', '=', owner).execute();
  await trx.executor.updateTable('app_store_transactions').set({ clerk_user_id: null, intent_id: null, updated_at: now })
    .where('clerk_user_id', '=', owner).execute();
  await trx.executor.updateTable('app_store_stripe_conflicts').set({
    clerk_user_id: null, machine_id: null, resize_server_type: null, resize_status: null, updated_at: now,
  }).where('clerk_user_id', '=', owner).execute();
  await trx.executor.deleteFrom('app_store_machines').where('clerk_user_id', '=', owner).execute();
  await trx.executor.deleteFrom('app_store_purchase_intents').where('clerk_user_id', '=', owner).execute();
  await trx.executor.deleteFrom('app_store_request_windows').where('clerk_user_id', '=', owner).execute();
  await trx.executor.deleteFrom('app_store_accounts').where('clerk_user_id', '=', owner).execute();
}
