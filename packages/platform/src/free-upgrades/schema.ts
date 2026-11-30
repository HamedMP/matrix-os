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

export interface FreeUpgradesTable {
  id: string;
  clerk_user_id: string;
  source_machine_id: string;
  source_generation: number;
  quote: ColumnType<FreeUpgradeQuote['quote'], string>;
  stripe_price_id: string;
  state: 'held' | 'checkout_pending' | 'paid' | 'abandoned';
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
      state TEXT NOT NULL CHECK (state IN ('held', 'checkout_pending', 'paid', 'abandoned')),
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
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_free_upgrades_active_owner
    ON free_upgrades(clerk_user_id) WHERE state <> 'abandoned'
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS upgrade_holds (
      upgrade_id TEXT PRIMARY KEY REFERENCES free_upgrades(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_upgrade_holds_expiry ON upgrade_holds(expires_at, upgrade_id)`.execute(db);
}
