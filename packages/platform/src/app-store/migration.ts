import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';

/**
 * Apple In-App Purchase schema (spec 2796). It runs in its own migration scope
 * after core, so the shared core revision is untouched. Purchase state is
 * never held in memory: every App Store fact the platform acts on is a row.
 */
export async function migrateAppStore(db: PlatformMigrationExecutor): Promise<void> {
  // One random UUID per owner, sent to Apple as appAccountToken. Clerk IDs are not UUIDs.
  await sql`
    CREATE TABLE IF NOT EXISTS app_store_accounts (
      clerk_user_id TEXT PRIMARY KEY CHECK (length(clerk_user_id) BETWEEN 1 AND 255),
      app_account_token UUID NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL
    )
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS app_store_purchase_intents (
      intent_id UUID PRIMARY KEY,
      clerk_user_id TEXT NOT NULL CHECK (length(clerk_user_id) BETWEEN 1 AND 255),
      kind TEXT NOT NULL CHECK (kind IN ('plan', 'credit')),
      product_id TEXT NOT NULL CHECK (product_id ~ '^com\\.matrixos\\.mobile\\.[a-z0-9.]{1,64}$'),
      plan_slug TEXT CHECK (plan_slug IN ('matrix_starter', 'matrix_builder', 'matrix_max')),
      region_slug TEXT CHECK (region_slug ~ '^region_[a-z0-9]{1,16}$'),
      credit_pack TEXT CHECK (credit_pack IN ('usd_5', 'usd_10', 'usd_25')),
      runtime_slot TEXT NOT NULL DEFAULT 'primary' CHECK (runtime_slot = 'primary'),
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fulfilled', 'expired')),
      transaction_id TEXT CHECK (transaction_id ~ '^[0-9]{1,32}$'),
      created_at TIMESTAMPTZ NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      fulfilled_at TIMESTAMPTZ,
      CHECK (
        (kind = 'plan' AND plan_slug IS NOT NULL AND region_slug IS NOT NULL AND credit_pack IS NULL)
        OR (kind = 'credit' AND credit_pack IS NOT NULL AND plan_slug IS NULL AND region_slug IS NULL)
      ),
      CHECK ((status = 'fulfilled') = (fulfilled_at IS NOT NULL))
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_app_store_purchase_intents_owner
    ON app_store_purchase_intents (clerk_user_id, created_at DESC)
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_app_store_purchase_intents_open
    ON app_store_purchase_intents (expires_at) WHERE status = 'open'
  `.execute(db);

  // One row per App Store subscription (original_transaction_id). The first
  // owner to link it wins; a deleted account leaves a tombstone so later
  // notifications are recorded and ignored, never claimed by someone else.
  await sql`
    CREATE TABLE IF NOT EXISTS app_store_subscriptions (
      original_transaction_id TEXT PRIMARY KEY CHECK (original_transaction_id ~ '^[0-9]{1,32}$'),
      clerk_user_id TEXT CHECK (length(clerk_user_id) BETWEEN 1 AND 255),
      product_id TEXT NOT NULL CHECK (product_id ~ '^com\\.matrixos\\.mobile\\.plan\\.[a-z]{1,16}\\.monthly$'),
      plan_slug TEXT NOT NULL CHECK (plan_slug IN ('matrix_starter', 'matrix_builder', 'matrix_max')),
      renewal_product_id TEXT CHECK (renewal_product_id ~ '^com\\.matrixos\\.mobile\\.plan\\.[a-z]{1,16}\\.monthly$'),
      status TEXT NOT NULL CHECK (status IN ('active', 'billing_retry', 'grace_period', 'expired', 'revoked')),
      expires_at TIMESTAMPTZ,
      grace_expires_at TIMESTAMPTZ,
      auto_renew BOOLEAN NOT NULL,
      environment TEXT NOT NULL CHECK (environment IN ('Production', 'Sandbox', 'Xcode', 'LocalTesting')),
      region_slug TEXT CHECK (region_slug ~ '^region_[a-z0-9]{1,16}$'),
      runtime_slot TEXT NOT NULL DEFAULT 'primary' CHECK (runtime_slot = 'primary'),
      claimed_by TEXT NOT NULL CHECK (claimed_by IN ('purchase', 'restore')),
      app_account_token_synced_at TIMESTAMPTZ,
      last_signed_at TIMESTAMPTZ NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
      tombstoned_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      CHECK ((clerk_user_id IS NULL) = (tombstoned_at IS NOT NULL))
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_app_store_subscriptions_owner
    ON app_store_subscriptions (clerk_user_id) WHERE clerk_user_id IS NOT NULL
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_app_store_subscriptions_reconcile
    ON app_store_subscriptions (status, expires_at) WHERE clerk_user_id IS NOT NULL
  `.execute(db);

  // Each renewal and each credit pack has its own transaction_id, so a purchase
  // posted by the app and announced by a notification is fulfilled once.
  await sql`
    CREATE TABLE IF NOT EXISTS app_store_transactions (
      transaction_id TEXT PRIMARY KEY CHECK (transaction_id ~ '^[0-9]{1,32}$'),
      original_transaction_id TEXT NOT NULL CHECK (original_transaction_id ~ '^[0-9]{1,32}$'),
      clerk_user_id TEXT CHECK (length(clerk_user_id) BETWEEN 1 AND 255),
      product_id TEXT NOT NULL CHECK (product_id ~ '^com\\.matrixos\\.mobile\\.[a-z0-9.]{1,64}$'),
      kind TEXT NOT NULL CHECK (kind IN ('subscription', 'credit')),
      credit_pack TEXT CHECK (credit_pack IN ('usd_5', 'usd_10', 'usd_25')),
      intent_id UUID,
      purchase_date TIMESTAMPTZ NOT NULL,
      revocation_date TIMESTAMPTZ,
      environment TEXT NOT NULL CHECK (environment IN ('Production', 'Sandbox', 'Xcode', 'LocalTesting')),
      outcome TEXT NOT NULL CHECK (outcome IN ('fulfilled', 'credited', 'revoked', 'refused')),
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      CHECK ((kind = 'credit') = (credit_pack IS NOT NULL))
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_app_store_transactions_original
    ON app_store_transactions (original_transaction_id)
  `.execute(db);
  // A refunded credit pack: what was taken back, and the part already spent (owed as debt).
  await sql`
    ALTER TABLE app_store_transactions
      ADD COLUMN IF NOT EXISTS credit_reversed_microusd BIGINT NOT NULL DEFAULT 0 CHECK (credit_reversed_microusd >= 0),
      ADD COLUMN IF NOT EXISTS credit_reversal_debt_microusd BIGINT NOT NULL DEFAULT 0 CHECK (credit_reversal_debt_microusd >= 0)
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_app_store_transactions_owner
    ON app_store_transactions (clerk_user_id, created_at DESC) WHERE clerk_user_id IS NOT NULL
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS app_store_notifications (
      notification_uuid UUID PRIMARY KEY,
      notification_type TEXT NOT NULL CHECK (notification_type ~ '^[A-Z_]{1,64}$'),
      subtype TEXT CHECK (subtype ~ '^[A-Z_]{1,64}$'),
      original_transaction_id TEXT CHECK (original_transaction_id ~ '^[0-9]{1,32}$'),
      transaction_id TEXT CHECK (transaction_id ~ '^[0-9]{1,32}$'),
      environment TEXT NOT NULL CHECK (environment IN ('Production', 'Sandbox', 'Xcode', 'LocalTesting')),
      signed_date TIMESTAMPTZ NOT NULL,
      received_at TIMESTAMPTZ NOT NULL,
      processed_at TIMESTAMPTZ,
      outcome TEXT CHECK (outcome IN ('applied', 'unclaimed', 'refused', 'recorded')),
      CHECK ((processed_at IS NULL) = (outcome IS NULL))
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_app_store_notifications_unclaimed
    ON app_store_notifications (original_transaction_id) WHERE outcome = 'unclaimed'
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_app_store_notifications_received
    ON app_store_notifications (received_at)
  `.execute(db);

  // Rate limits live here, not in memory: one counter per owner, route and hour.
  await sql`
    CREATE TABLE IF NOT EXISTS app_store_request_windows (
      clerk_user_id TEXT NOT NULL CHECK (length(clerk_user_id) BETWEEN 1 AND 255),
      route TEXT NOT NULL CHECK (route IN ('intents', 'transactions', 'restore')),
      window_start TIMESTAMPTZ NOT NULL,
      request_count INTEGER NOT NULL CHECK (request_count > 0),
      PRIMARY KEY (clerk_user_id, route, window_start)
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_app_store_request_windows_start
    ON app_store_request_windows (window_start)
  `.execute(db);

  // State is ordered by the period it covers (expires_at, then this purchase
  // date), never by Apple's signing time: Apple signs old transactions again.
  await sql`ALTER TABLE app_store_subscriptions ADD COLUMN IF NOT EXISTS purchased_at TIMESTAMPTZ`.execute(db);
  // Every reconcile attempt stamps the row, so rows Apple keeps failing on go to the back.
  await sql`ALTER TABLE app_store_subscriptions ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ`.execute(db);
  // The newest state Apple signed for this transaction: an older one never replaces it.
  await sql`ALTER TABLE app_store_transactions ADD COLUMN IF NOT EXISTS last_signed_at TIMESTAMPTZ`.execute(db);
  // When the daily job last asked Apple about an unclaimed purchase, so every one gets its turn.
  await sql`ALTER TABLE app_store_notifications ADD COLUMN IF NOT EXISTS unclaimed_checked_at TIMESTAMPTZ`.execute(db);
  // Jobs run by date, not by process uptime: workers restart more often than daily.
  await sql`
    CREATE TABLE IF NOT EXISTS app_store_job_runs (
      job TEXT PRIMARY KEY CHECK (job IN ('sweep', 'reconcile', 'daily')),
      completed_at TIMESTAMPTZ,
      lease_until TIMESTAMPTZ
    )
  `.execute(db);

  // A Stripe subscription that raced an App Store plan (spec 2796 double-billing
  // guards): canceled and its latest paid invoice refunded in full by the
  // conflict sweep, outside any database transaction. A Stripe-first takeover
  // may also resize the computer up to Apple's larger plan. Rows lose their
  // owner on account deletion; the refund still completes.
  await sql`
    CREATE TABLE IF NOT EXISTS app_store_stripe_conflicts (
      stripe_subscription_id TEXT PRIMARY KEY CHECK (stripe_subscription_id ~ '^sub_[A-Za-z0-9]{1,255}$'),
      clerk_user_id TEXT CHECK (length(clerk_user_id) BETWEEN 1 AND 255),
      direction TEXT NOT NULL CHECK (direction IN ('stripe_first', 'apple_first', 'test_account')),
      original_transaction_id TEXT CHECK (original_transaction_id ~ '^[0-9]{1,32}$'),
      status TEXT NOT NULL CHECK (status IN ('pending', 'awaiting_settlement', 'refund_pending', 'refund_failed', 'done')),
      refund_id TEXT CHECK (refund_id ~ '^re_[A-Za-z0-9]{1,255}$'),
      refund_status TEXT CHECK (refund_status IN ('pending', 'requires_action', 'succeeded', 'failed', 'canceled')),
      refund_round INTEGER NOT NULL DEFAULT 0 CHECK (refund_round BETWEEN 0 AND 3),
      machine_id TEXT CHECK (length(machine_id) BETWEEN 1 AND 255),
      resize_server_type TEXT CHECK (resize_server_type ~ '^[a-z0-9-]{1,32}$'),
      resize_status TEXT CHECK (resize_status IN ('pending', 'done', 'failed')),
      resize_attempts INTEGER NOT NULL DEFAULT 0 CHECK (resize_attempts >= 0),
      generation INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      lease_until TIMESTAMPTZ,
      next_attempt_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      completed_at TIMESTAMPTZ,
      CHECK ((direction = 'test_account') = (original_transaction_id IS NULL)),
      CHECK ((resize_server_type IS NULL) = (resize_status IS NULL)),
      CHECK (resize_server_type IS NULL OR machine_id IS NOT NULL)
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_app_store_stripe_conflicts_due
    ON app_store_stripe_conflicts (created_at) WHERE status <> 'done' OR resize_status = 'pending'
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_app_store_stripe_conflicts_refund
    ON app_store_stripe_conflicts (refund_id) WHERE refund_id IS NOT NULL
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_app_store_stripe_conflicts_owner
    ON app_store_stripe_conflicts (clerk_user_id) WHERE clerk_user_id IS NOT NULL
  `.execute(db);

  // The computer each App Store subscription built, tagged with the subscription's
  // environment, so the hourly sweep removes a sandbox computer 24 h after its
  // test subscription ended (sandbox-cleanup.ts). Rows go with the account.
  await sql`
    CREATE TABLE IF NOT EXISTS app_store_machines (
      machine_id TEXT PRIMARY KEY CHECK (length(machine_id) BETWEEN 1 AND 255),
      clerk_user_id TEXT NOT NULL CHECK (length(clerk_user_id) BETWEEN 1 AND 255),
      original_transaction_id TEXT NOT NULL CHECK (original_transaction_id ~ '^[0-9]{1,32}$'),
      environment TEXT NOT NULL CHECK (environment IN ('Production', 'Sandbox', 'Xcode', 'LocalTesting')),
      created_at TIMESTAMPTZ NOT NULL
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_app_store_machines_sandbox
    ON app_store_machines (clerk_user_id, created_at) WHERE environment = 'Sandbox'
  `.execute(db);

  // The entitlement names the App Store subscription it comes from.
  await sql`ALTER TABLE billing_entitlements ADD COLUMN IF NOT EXISTS app_store_original_transaction_id TEXT`.execute(db);
  await sql`
    ALTER TABLE billing_entitlements
      DROP CONSTRAINT IF EXISTS billing_entitlements_app_store_reference_check,
      ADD CONSTRAINT billing_entitlements_app_store_reference_check CHECK (
        (source = 'app_store') = (app_store_original_transaction_id IS NOT NULL)
        AND (source <> 'app_store' OR plan_slug IN ('matrix_starter', 'matrix_builder', 'matrix_max'))
      )
  `.execute(db);
  // One Apple subscription backs at most one owner's entitlement.
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_billing_entitlements_app_store_subscription
    ON billing_entitlements (app_store_original_transaction_id)
    WHERE app_store_original_transaction_id IS NOT NULL
  `.execute(db);

  // A suspend or resume is driven by exactly one subscription: Stripe or App Store.
  await sql`ALTER TABLE billing_runtime_actions ALTER COLUMN stripe_subscription_id DROP NOT NULL`.execute(db);
  await sql`ALTER TABLE billing_runtime_actions ADD COLUMN IF NOT EXISTS app_store_original_transaction_id TEXT`.execute(db);
  await sql`
    ALTER TABLE billing_runtime_actions
      DROP CONSTRAINT IF EXISTS billing_runtime_actions_subscription_reference_check,
      ADD CONSTRAINT billing_runtime_actions_subscription_reference_check
        CHECK (num_nonnulls(stripe_subscription_id, app_store_original_transaction_id) = 1)
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_billing_runtime_actions_app_store
    ON billing_runtime_actions (app_store_original_transaction_id)
    WHERE app_store_original_transaction_id IS NOT NULL
  `.execute(db);

  // One plan purchase outstanding per owner (spec 2796 double-billing guards).
  // A device that starts another replaces its own intent; the app releases one
  // StoreKit proved was not bought. Both stay on record, because a purchase
  // already on its way to Apple can still arrive for them: releasing an intent
  // reopens the one it replaced. `refused` closes an intent whose purchase
  // Apple charged and this account could not take.
  await sql`
    ALTER TABLE app_store_purchase_intents
      DROP CONSTRAINT IF EXISTS app_store_purchase_intents_status_check,
      ADD CONSTRAINT app_store_purchase_intents_status_check
        CHECK (status IN ('open', 'fulfilled', 'expired', 'replaced', 'released', 'refused')),
      ADD COLUMN IF NOT EXISTS replaces_intent_id UUID
  `.execute(db);
  // Rows written before the index existed keep only the owner's newest open plan intent.
  await sql`
    UPDATE app_store_purchase_intents SET status = 'expired'
    WHERE kind = 'plan' AND status = 'open' AND intent_id NOT IN (
      SELECT DISTINCT ON (clerk_user_id) intent_id FROM app_store_purchase_intents
      WHERE kind = 'plan' AND status = 'open'
      ORDER BY clerk_user_id, created_at DESC, intent_id
    )
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_app_store_purchase_intents_outstanding_plan
    ON app_store_purchase_intents (clerk_user_id) WHERE kind = 'plan' AND status = 'open'
  `.execute(db);
  await sql`
    ALTER TABLE app_store_request_windows
      DROP CONSTRAINT IF EXISTS app_store_request_windows_route_check,
      ADD CONSTRAINT app_store_request_windows_route_check
        CHECK (route IN ('intents', 'transactions', 'restore', 'release'))
  `.execute(db);
}
