import type { FreeUpgradeQuote } from '@matrix-os/contracts';
import type { ColumnType, Generated } from 'kysely';
import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';

export interface UpgradePaymentIdentity {
  invoiceId: string;
  customerId: string;
  subscriptionId: string;
}

export interface UpgradeInvoicePayment extends UpgradePaymentIdentity {
  paidAt: string;
}

export type FreeUpgradeState =
  | 'held' | 'checkout_pending' | 'paid' | 'target_building' | 'warm_synced'
  | 'read_only' | 'final_synced' | 'restored' | 'verified_target' | 'switched'
  | 'verified' | 'source_retired' | 'aborting' | 'reversed' | 'abandoned';

export interface FreeUpgradesTable {
  id: string;
  clerk_user_id: string;
  source_machine_id: string;
  source_generation: number;
  quote: ColumnType<FreeUpgradeQuote['quote'], string>;
  stripe_price_id: string;
  state: FreeUpgradeState;
  target_machine_id: Generated<string | null>;
  lease_id: Generated<string | null>;
  lease_until: Generated<string | null>;
  read_only_at: Generated<string | null>;
  verified_at: Generated<string | null>;
  switched_at: Generated<string | null>;
  activated_at: Generated<string | null>;
  rollback_requested_by: Generated<string | null>;
  rollback_requested_at: Generated<string | null>;
  rollback_fence_at: Generated<string | null>;
  rollback_exported_at: Generated<string | null>;
  rollback_failed_at: Generated<string | null>;
  failed_at: Generated<string | null>;
  next_attempt_at: Generated<string | null>;
  stripe_checkout: ColumnType<UpgradePaymentIdentity | null, string | null | undefined, string | null>;
  stripe_payment: ColumnType<UpgradeInvoicePayment | null, string | null | undefined, string | null>;
  checkout_customer_id: Generated<string | null>;
  checkout_expires_at: Generated<string | null>;
  checkout_return_path: Generated<string | null>;
  paid_at: Generated<string | null>;
  generation: number;
  created_at: string;
}

export interface UpgradeHoldsTable {
  upgrade_id: string;
  expires_at: string;
}

export async function migrateFreeUpgrades(db: PlatformMigrationExecutor): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS free_upgrades (
      id TEXT PRIMARY KEY,
      clerk_user_id TEXT NOT NULL,
      source_machine_id TEXT NOT NULL,
      source_generation INTEGER NOT NULL CHECK (source_generation >= 1),
      quote JSONB NOT NULL,
      stripe_price_id TEXT NOT NULL,
      state TEXT NOT NULL,
      stripe_checkout JSONB,
      stripe_payment JSONB,
      checkout_customer_id TEXT,
      checkout_expires_at TEXT,
      checkout_return_path TEXT,
      paid_at TEXT,
      generation INTEGER NOT NULL CHECK (generation >= 1),
      created_at TEXT NOT NULL
    )
  `.execute(db);
  await sql`ALTER TABLE free_upgrades
    ADD COLUMN IF NOT EXISTS target_machine_id TEXT,
    ADD COLUMN IF NOT EXISTS lease_id TEXT,
    ADD COLUMN IF NOT EXISTS lease_until TEXT,
    ADD COLUMN IF NOT EXISTS read_only_at TEXT,
    ADD COLUMN IF NOT EXISTS verified_at TEXT,
    ADD COLUMN IF NOT EXISTS switched_at TEXT,
    ADD COLUMN IF NOT EXISTS activated_at TEXT,
    ADD COLUMN IF NOT EXISTS rollback_requested_by TEXT,
    ADD COLUMN IF NOT EXISTS rollback_requested_at TEXT,
    ADD COLUMN IF NOT EXISTS rollback_fence_at TEXT,
    ADD COLUMN IF NOT EXISTS rollback_exported_at TEXT,
    ADD COLUMN IF NOT EXISTS rollback_failed_at TEXT,
    ADD COLUMN IF NOT EXISTS failed_at TEXT,
    ADD COLUMN IF NOT EXISTS next_attempt_at TEXT,
    DROP CONSTRAINT IF EXISTS free_upgrades_state_check,
    ADD CONSTRAINT free_upgrades_state_check CHECK (state IN (
      'held', 'checkout_pending', 'paid', 'target_building', 'warm_synced', 'read_only', 'final_synced',
      'restored', 'verified_target', 'switched', 'verified', 'source_retired', 'aborting', 'reversed', 'abandoned'
    ))
  `.execute(db);
  await sql`DROP INDEX IF EXISTS idx_free_upgrades_active_owner`.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_free_upgrades_active_owner
    ON free_upgrades(clerk_user_id) WHERE state NOT IN ('abandoned', 'source_retired')
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS upgrade_holds (
      upgrade_id TEXT PRIMARY KEY REFERENCES free_upgrades(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL
    )
  `.execute(db);
  await sql`ALTER TABLE ai_credit_checkout_claims ADD COLUMN IF NOT EXISTS funding_machine_id TEXT
    REFERENCES user_machines(machine_id) ON UPDATE CASCADE`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_upgrade_holds_expiry ON upgrade_holds(expires_at, upgrade_id)`.execute(db);
}
