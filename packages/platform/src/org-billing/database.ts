/**
 * Org billing accounts (WS-11 D7; WS-15-reviewed design, R2/R3/R5). One Stripe customer per org,
 * state written only from Stripe's current view with revision checks. No foreign key to
 * organizations: deleting an org must never silently drop the only record of a charging customer (R5).
 */
import { sql, type ColumnType, type Generated, type Kysely, type Transaction } from "kysely";
import { runPlatformMigration } from "../migration-runner.js";
import type { FdeFleetDatabase } from "../fde-fleet/database.js";

export interface OrganizationBillingAccountsTable {
  organization_id: string;
  stripe_customer_id: string | null;
  state: "none" | "setup_pending" | "active" | "past_due" | "closing";
  card_brand: string | null;
  card_last4: string | null;
  revision: Generated<number>;
  updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
}

export interface OrgBillingDatabase extends FdeFleetDatabase {
  organization_billing_accounts: OrganizationBillingAccountsTable;
}

export const ORG_BILLING_SCHEMA_REVISION = { generation: 1, fingerprint: "ws11-org-billing-accounts-v1" } as const;

export async function bootstrapOrgBillingDatabase(db: Kysely<OrgBillingDatabase>): Promise<void> {
  await runPlatformMigration(db, (transaction) => createTables(transaction), { scope: "org-billing", revision: ORG_BILLING_SCHEMA_REVISION });
}

async function createTables(db: Transaction<OrgBillingDatabase>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS organization_billing_accounts (
      organization_id TEXT PRIMARY KEY CHECK (char_length(organization_id) BETWEEN 1 AND 128),
      stripe_customer_id TEXT UNIQUE CHECK (stripe_customer_id IS NULL OR char_length(stripe_customer_id) BETWEEN 1 AND 255),
      state TEXT NOT NULL DEFAULT 'none' CHECK (state IN ('none', 'setup_pending', 'active', 'past_due', 'closing')),
      card_brand TEXT CHECK (card_brand IS NULL OR char_length(card_brand) BETWEEN 1 AND 32),
      card_last4 TEXT CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
}
