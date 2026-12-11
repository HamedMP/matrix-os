import { sql, type Generated, type Kysely, type Transaction } from "kysely";
import type { NotificationPushTokensTable } from "../notifications/schema.js";

/**
 * Owner-Postgres tables for Studio v2 mobile (spec 2794 §5). Own migration
 * ledger and advisory lock, like bootstrapNotificationDatabase. Expand-only:
 * an older host bundle ignores these tables.
 */
export interface MobileDeviceCapabilitiesTable {
  token_hash: string;
  owner_id: string;
  capabilities: string[];
  device_secret: Buffer;
  app_build: string;
  updated_at: Date;
  registration_generation: string | null;
}

export interface MobileActionTokensTable {
  token_hash: string;
  owner_id: string;
  device_token_hash: string;
  approval_id: string;
  approval_revision: number;
  action_digest: string;
  session_generation: string;
  allowed: string[];
  expires_at: Date;
  claimed_decision: string | null;
  claimed_at: Date | null;
  consumed_at: Date | null;
  /** What the decision actually did, written with consumed_at. */
  outcome: string | null;
  outcome_decision: string | null;
  created_at: Date;
  /** Legacy timestamp binding, retained for bundle rollback. */
  registration_created_at: Date | null;
  registration_generation: string | null;
}

export interface MobileSchemaMigrationsTable {
  version: number;
  name: string;
  applied_at: Generated<Date>;
}

export interface MobileDatabase {
  mobile_device_capabilities: MobileDeviceCapabilitiesTable;
  mobile_action_tokens: MobileActionTokensTable;
  mobile_schema_migrations: MobileSchemaMigrationsTable;
  /** Read only, owned by the notification schema (spec 652). */
  notification_push_tokens: NotificationPushTokensTable;
}

interface MobileMigration {
  version: number;
  name: string;
  up(trx: Transaction<MobileDatabase>): Promise<void>;
}

export const MOBILE_MIGRATIONS: readonly MobileMigration[] = [
  {
    version: 1,
    name: "push_action_tokens",
    async up(trx) {
      await sql`
        CREATE TABLE IF NOT EXISTS mobile_device_capabilities (
          token_hash TEXT PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
          owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
          capabilities TEXT[] NOT NULL CHECK (cardinality(capabilities) <= 8),
          device_secret BYTEA NOT NULL CHECK (octet_length(device_secret) = 32),
          app_build TEXT NOT NULL CHECK (char_length(app_build) BETWEEN 1 AND 32),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `.execute(trx);
      await sql`CREATE INDEX IF NOT EXISTS idx_mobile_device_capabilities_owner ON mobile_device_capabilities(owner_id)`.execute(trx);
      await sql`
        CREATE TABLE IF NOT EXISTS mobile_action_tokens (
          token_hash TEXT PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
          owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
          device_token_hash TEXT NOT NULL CHECK (device_token_hash ~ '^[0-9a-f]{64}$'),
          approval_id TEXT NOT NULL CHECK (char_length(approval_id) BETWEEN 1 AND 128),
          approval_revision INTEGER NOT NULL CHECK (approval_revision >= 0),
          action_digest TEXT NOT NULL CHECK (action_digest ~ '^[0-9a-f]{64}$'),
          session_generation INTEGER NOT NULL CHECK (session_generation >= 0),
          allowed TEXT[] NOT NULL CHECK (cardinality(allowed) BETWEEN 1 AND 2),
          expires_at TIMESTAMPTZ NOT NULL,
          claimed_decision TEXT NULL CHECK (claimed_decision IN ('approve', 'deny')),
          claimed_at TIMESTAMPTZ NULL,
          consumed_at TIMESTAMPTZ NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `.execute(trx);
      await sql`CREATE INDEX IF NOT EXISTS idx_mobile_action_tokens_owner_expiry ON mobile_action_tokens(owner_id, expires_at)`.execute(trx);
    },
  },
  {
    // Applied migrations never change: later columns arrive as new versions.
    version: 2,
    name: "action_token_outcome",
    async up(trx) {
      await sql`ALTER TABLE mobile_action_tokens ADD COLUMN IF NOT EXISTS outcome TEXT NULL CHECK (outcome IN ('applied', 'already_decided', 'expired'))`.execute(trx);
      await sql`ALTER TABLE mobile_action_tokens ADD COLUMN IF NOT EXISTS outcome_decision TEXT NULL CHECK (outcome_decision IN ('approve', 'deny'))`.execute(trx);
      // A token used before this column existed reads as already decided (winner unknown).
      await sql`UPDATE mobile_action_tokens SET outcome = 'already_decided' WHERE consumed_at IS NOT NULL AND outcome IS NULL`.execute(trx);
      await sql`ALTER TABLE mobile_action_tokens ADD CONSTRAINT mobile_action_tokens_outcome_with_use CHECK ((consumed_at IS NULL) = (outcome IS NULL))`.execute(trx);
    },
  },
  {
    // WS-4 session generations are opaque strings (spec 2782), not counters.
    version: 3,
    name: "session_generation_text",
    async up(trx) {
      await sql`ALTER TABLE mobile_action_tokens DROP CONSTRAINT IF EXISTS mobile_action_tokens_session_generation_check`.execute(trx);
      await sql`ALTER TABLE mobile_action_tokens ALTER COLUMN session_generation TYPE TEXT USING session_generation::text`.execute(trx);
      await sql`ALTER TABLE mobile_action_tokens ADD CONSTRAINT mobile_action_tokens_session_generation_text CHECK (char_length(session_generation) BETWEEN 1 AND 64)`.execute(trx);
    },
  },
  {
    // A token is bound to the delivery registration it was minted for. Tokens already
    // outstanding stay unbound and never claim: the phone falls back to opening the app.
    version: 4,
    name: "action_token_registration",
    async up(trx) {
      await sql`ALTER TABLE mobile_action_tokens ADD COLUMN IF NOT EXISTS registration_created_at TIMESTAMPTZ NULL`.execute(trx);
    },
  },
  {
    version: 5,
    name: "push_registration_generation",
    async up(trx) {
      // Existing grants and actions cannot be attributed to an opaque generation.
      // The next capability sync enables rich pushes on the current registration.
      await sql`ALTER TABLE mobile_device_capabilities ADD COLUMN registration_generation UUID NULL`.execute(trx);
      await sql`ALTER TABLE mobile_action_tokens ADD COLUMN registration_generation UUID NULL`.execute(trx);
    },
  },
  {
    // A token whose approval was reopened after the push records "changed" (Codex run 4 P1-4).
    version: 6,
    name: "action_token_outcome_changed",
    async up(trx) {
      await sql`ALTER TABLE mobile_action_tokens DROP CONSTRAINT IF EXISTS mobile_action_tokens_outcome_check`.execute(trx);
      await sql`ALTER TABLE mobile_action_tokens ADD CONSTRAINT mobile_action_tokens_outcome_known CHECK (outcome IN ('applied', 'already_decided', 'expired', 'changed'))`.execute(trx);
    },
  },
];

export async function bootstrapMobileDatabase(db: Kysely<MobileDatabase>): Promise<{ applied: number[] }> {
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended('matrix-mobile-schema', 0))`.execute(trx);
    await sql`
      CREATE TABLE IF NOT EXISTS mobile_schema_migrations (
        version INTEGER PRIMARY KEY CHECK (version > 0),
        name TEXT NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{0,63}$'),
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(trx);
    const done = new Set((await trx.selectFrom("mobile_schema_migrations").select("version").execute()).map((row) => row.version));
    const applied: number[] = [];
    for (const migration of MOBILE_MIGRATIONS) {
      if (done.has(migration.version)) continue;
      await migration.up(trx);
      await trx.insertInto("mobile_schema_migrations").values({ version: migration.version, name: migration.name }).execute();
      applied.push(migration.version);
    }
    return { applied };
  });
}
