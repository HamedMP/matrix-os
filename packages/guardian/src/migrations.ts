import { sql, type Kysely } from "kysely";
import type { GuardianDatabase } from "./db.js";

// Idempotent startup schema for the Guardian's own database. Each statement
// is safe to rerun; the whole set runs in one transaction.

/** Memory notes cap, in UTF-8 bytes. */
export const GUARDIAN_MEMORY_NOTES_MAX_BYTES = 8192;

const STATEMENTS = [
  sql`CREATE TABLE IF NOT EXISTS guardian_cases (
    id TEXT PRIMARY KEY,
    clerk_user_id TEXT NOT NULL,
    dedup_key TEXT NOT NULL UNIQUE,
    rule_id TEXT NOT NULL,
    error_class TEXT,
    diagnosis TEXT,
    confidence REAL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
    message_status TEXT NOT NULL DEFAULT 'pending',
    slack_ts TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  sql`CREATE INDEX IF NOT EXISTS guardian_cases_user_idx ON guardian_cases (clerk_user_id, created_at DESC)`,
  sql`CREATE TABLE IF NOT EXISTS guardian_memory (
    clerk_user_id TEXT PRIMARY KEY,
    notes TEXT NOT NULL DEFAULT '' CHECK (octet_length(notes) <= ${sql.lit(GUARDIAN_MEMORY_NOTES_MAX_BYTES)}),
    session_id TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  // Resumes of session_id so far; diagnosis starts a fresh session after five.
  sql`ALTER TABLE guardian_memory ADD COLUMN IF NOT EXISTS resume_count INTEGER NOT NULL DEFAULT 0 CHECK (resume_count >= 0)`,
  sql`CREATE TABLE IF NOT EXISTS guardian_fleet_alerts (
    error_class TEXT NOT NULL,
    window_start TIMESTAMPTZ NOT NULL,
    count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
    acked_at TIMESTAMPTZ,
    PRIMARY KEY (error_class, window_start)
  )`,
  sql`CREATE TABLE IF NOT EXISTS guardian_spend (
    day TEXT PRIMARY KEY CHECK (day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
    usd NUMERIC(12, 6) NOT NULL DEFAULT 0 CHECK (usd >= 0)
  )`,
];

export async function runGuardianMigrations(db: Kysely<GuardianDatabase>): Promise<void> {
  await db.transaction().execute(async trx => {
    for (const statement of STATEMENTS) await statement.execute(trx);
  });
}
