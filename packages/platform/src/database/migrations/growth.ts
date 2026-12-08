import { sql, type ColumnType, type Generated } from 'kysely';
import type { PlatformMigrationExecutor } from '../migration-types.js';

/**
 * Spec 2793 (Studio v2 WS-16, ENG-772): launch and growth tables. Every table
 * is new (expand); the one exception is `metal_hosts.region`, added nullable
 * and backfilled to the seeded region. Contract (NOT NULL) waits a release.
 * Account deletion erases every owner row (account-deletion/cleanup-data.ts).
 */
export async function migrateGrowth(db: PlatformMigrationExecutor): Promise<void> {
  // Free-plan regions. `eu-de` is seeded from the current env cap by the
  // regions repository at startup, so a fresh database needs no env here.
  await sql`
    CREATE TABLE IF NOT EXISTS growth_free_regions (
      region_id TEXT PRIMARY KEY CHECK (region_id ~ '^[a-z]{2}-[a-z0-9-]{1,30}$'),
      label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 64),
      cap INTEGER NOT NULL CHECK (cap >= 0 AND cap <= 1000000),
      open BOOLEAN NOT NULL DEFAULT true,
      invite_mode TEXT NOT NULL DEFAULT 'auto' CHECK (invite_mode IN ('fixed', 'auto')),
      invites_per_day INTEGER NOT NULL DEFAULT 0 CHECK (invites_per_day >= 0 AND invites_per_day <= 1000),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
      updated_by TEXT NOT NULL DEFAULT 'system' CHECK (updated_by ~ '^[A-Za-z0-9._@:-]{1,128}$'),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`ALTER TABLE metal_hosts ADD COLUMN IF NOT EXISTS region TEXT`.execute(db);
  await sql`UPDATE metal_hosts SET region = 'eu-de' WHERE region IS NULL`.execute(db);

  // One active entry per owner and region; `seq` orders the queue. No plain
  // email is stored: the HMAC only detects repeat sign-ups (R-AB-1), and the
  // sender reads the address from Clerk at send time.
  await sql`
    CREATE TABLE IF NOT EXISTS growth_waitlist_entries (
      id UUID PRIMARY KEY,
      region_id TEXT NOT NULL REFERENCES growth_free_regions(region_id),
      clerk_user_id TEXT NOT NULL CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      email_hmac TEXT NOT NULL CHECK (email_hmac ~ '^[a-f0-9]{64}$'),
      use_case TEXT NOT NULL CHECK (use_case IN ('coding', 'automation', 'personal_assistant', 'team', 'other')),
      seq BIGSERIAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'waiting'
        CHECK (status IN ('waiting', 'invited', 'claimed', 'expired', 'removed')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      invited_at TIMESTAMPTZ,
      claimed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS growth_waitlist_entries_active_owner
    ON growth_waitlist_entries (region_id, clerk_user_id) WHERE status IN ('waiting', 'invited')
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS growth_waitlist_entries_queue
    ON growth_waitlist_entries (region_id, seq) WHERE status = 'waiting'
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS growth_waitlist_entries_claims
    ON growth_waitlist_entries (region_id, claimed_at) WHERE claimed_at IS NOT NULL
  `.execute(db);
  // Early growth builds indexed only the owner. Replace that index once so
  // account export can page by owner and id on upgraded databases as well.
  await sql`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_index
        WHERE indexrelid = to_regclass('growth_waitlist_entries_owner') AND indnkeyatts = 1) THEN
        DROP INDEX growth_waitlist_entries_owner;
      END IF;
    END $$
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS growth_waitlist_entries_owner
    ON growth_waitlist_entries (clerk_user_id, id)
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS growth_waitlist_rejoin_positions (
      clerk_user_id TEXT NOT NULL CHECK (clerk_user_id ~ '^user_[A-Za-z0-9_-]{1,150}$'),
      region_id TEXT NOT NULL REFERENCES growth_free_regions(region_id),
      seq BIGINT NOT NULL,
      PRIMARY KEY (clerk_user_id, region_id)
    )
  `.execute(db);
}

export interface GrowthFreeRegionsTable {
  region_id: string;
  label: string;
  cap: number;
  open: ColumnType<boolean, boolean | undefined, boolean>;
  invite_mode: ColumnType<'fixed' | 'auto', 'fixed' | 'auto' | undefined, 'fixed' | 'auto'>;
  invites_per_day: ColumnType<number, number | undefined, number>;
  revision: ColumnType<number, number | undefined, number>;
  updated_by: ColumnType<string, string | undefined, string>;
  updated_at: ColumnType<string, string | undefined, string>;
}

export interface GrowthWaitlistEntriesTable {
  id: string;
  region_id: string;
  clerk_user_id: string;
  email_hmac: string;
  use_case: string;
  seq: Generated<string>;
  status: ColumnType<string, string | undefined, string>;
  created_at: ColumnType<string, string | undefined, never>;
  invited_at: ColumnType<string | null, string | null | undefined, string | null>;
  claimed_at: ColumnType<string | null, string | null | undefined, string | null>;
  updated_at: ColumnType<string, string | undefined, string>;
}

export interface GrowthWaitlistRejoinPositionsTable {
  clerk_user_id: string;
  region_id: string;
  seq: string;
}
