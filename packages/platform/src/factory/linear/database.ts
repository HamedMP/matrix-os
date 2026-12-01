/**
 * Platform tables for the Linear agent (spec 2730 "Anti-goals": the platform
 * holds installation credentials and control metadata only, never card text
 * or conversations). Self-bootstrapping under the platform migration lock.
 */
import { sql, type ColumnType, type Kysely } from "kysely";
import { runPlatformMigration } from "../../migration-runner.js";

type Timestamp = Date | string;

export interface FactoryLinearDatabase {
  /** One Matrix owner per Linear workspace (Phase 1). */
  factory_linear_installations: {
    organization_id: string;
    owner_id: string;
    installed_by: string;
    app_user_id: string;
    /** The installing owner's own Linear user (not the app user), once known; maps their events to the owner. */
    owner_linear_user_id: ColumnType<string | null, string | null | undefined, string | null>;
    organization_name: string;
    encrypted_access_token: string;
    encrypted_refresh_token: string | null;
    access_expires_at: Timestamp | null;
    state: "active" | "revoked";
    /** When the owner last (re)installed; token refreshes never move it, so it alone orders revocations. */
    installed_at: ColumnType<Timestamp | null, Timestamp | null | undefined, Timestamp | null>;
    updated_at: Timestamp;
  };
  factory_linear_oauth_states: {
    hash: string;
    owner_id: string;
    expires_at: Timestamp;
    consumed_at: Timestamp | null;
  };
  /**
   * Webhook dedupe by stable event id (24 h), and the delivery outbox: a row
   * with `encrypted_event` is acknowledged to Linear but not yet delivered.
   * The sealed event is cleared once delivered (or answered with the
   * unreachable activity), so event text stays only while delivery is pending.
   */
  factory_linear_event_receipts: {
    organization_id: string;
    event_id: string;
    received_at: Timestamp;
    /** The Linear agent session, for in-order delivery of one session's events. */
    session_id: ColumnType<string | null, string | null | undefined, string | null>;
    encrypted_event: ColumnType<string | null, string | null | undefined, string | null>;
    /** The instance delivering it holds it until then; afterwards any instance recovers it. */
    delivery_claimed_until: ColumnType<Timestamp | null, Timestamp | null | undefined, Timestamp | null>;
    delivery_attempts: ColumnType<number, number | undefined, number>;
    /** The owner whose installation acknowledged the event; recovery delivers only while it still owns the workspace. */
    owner_id: ColumnType<string | null, string | null | undefined, string | null>;
  };
  /** Activity proxy idempotency on the caller's `clientMessageId` (24 h). */
  factory_linear_activity_intents: {
    organization_id: string;
    client_message_id: string;
    owner_id: string;
    session_id: string | null;
    activity_id: string | null;
    state: "prepared" | "sent";
    /** One request at a time owns a prepared intent until this time (concurrent retries back off). */
    claimed_until: ColumnType<Timestamp | null, Timestamp | null | undefined, Timestamp | null>;
    created_at: Timestamp;
  };
}

export async function bootstrapFactoryLinearDatabase(db: Kysely<FactoryLinearDatabase>): Promise<void> {
  await runPlatformMigration(db, async (trx) => {
    await sql`CREATE TABLE IF NOT EXISTS factory_linear_installations (
      organization_id TEXT PRIMARY KEY CHECK (char_length(organization_id) <= 128),
      owner_id TEXT NOT NULL CHECK (char_length(owner_id) <= 200),
      installed_by TEXT NOT NULL CHECK (char_length(installed_by) <= 200),
      app_user_id TEXT NOT NULL CHECK (char_length(app_user_id) <= 128),
      organization_name TEXT NOT NULL CHECK (char_length(organization_name) <= 200),
      encrypted_access_token TEXT NOT NULL CHECK (char_length(encrypted_access_token) <= 8192),
      encrypted_refresh_token TEXT CHECK (char_length(encrypted_refresh_token) <= 8192),
      access_expires_at TIMESTAMPTZ,
      state TEXT NOT NULL CHECK (state IN ('active','revoked')),
      updated_at TIMESTAMPTZ NOT NULL
    )`.execute(trx);
    await sql`ALTER TABLE factory_linear_installations ADD COLUMN IF NOT EXISTS owner_linear_user_id TEXT
      CHECK (owner_linear_user_id IS NULL OR char_length(owner_linear_user_id) <= 128)`.execute(trx);
    await sql`ALTER TABLE factory_linear_installations ADD COLUMN IF NOT EXISTS installed_at TIMESTAMPTZ`.execute(trx);
    await sql`CREATE INDEX IF NOT EXISTS factory_linear_installations_owner ON factory_linear_installations(owner_id)`.execute(trx);
    await sql`CREATE TABLE IF NOT EXISTS factory_linear_oauth_states (
      hash TEXT PRIMARY KEY CHECK (char_length(hash) = 64),
      owner_id TEXT NOT NULL CHECK (char_length(owner_id) <= 200),
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ
    )`.execute(trx);
    await sql`CREATE INDEX IF NOT EXISTS factory_linear_oauth_states_owner ON factory_linear_oauth_states(owner_id, expires_at)`.execute(trx);
    await sql`CREATE TABLE IF NOT EXISTS factory_linear_event_receipts (
      organization_id TEXT NOT NULL CHECK (char_length(organization_id) <= 128),
      event_id TEXT NOT NULL CHECK (char_length(event_id) <= 200),
      received_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (organization_id, event_id)
    )`.execute(trx);
    await sql`CREATE INDEX IF NOT EXISTS factory_linear_event_receipts_age ON factory_linear_event_receipts(received_at)`.execute(trx);
    await sql`ALTER TABLE factory_linear_event_receipts ADD COLUMN IF NOT EXISTS session_id TEXT
      CHECK (session_id IS NULL OR char_length(session_id) <= 128)`.execute(trx);
    await sql`ALTER TABLE factory_linear_event_receipts ADD COLUMN IF NOT EXISTS encrypted_event TEXT
      CHECK (encrypted_event IS NULL OR char_length(encrypted_event) <= 262144)`.execute(trx);
    await sql`ALTER TABLE factory_linear_event_receipts ADD COLUMN IF NOT EXISTS delivery_claimed_until TIMESTAMPTZ`.execute(trx);
    await sql`ALTER TABLE factory_linear_event_receipts ADD COLUMN IF NOT EXISTS delivery_attempts INTEGER NOT NULL DEFAULT 0`.execute(trx);
    await sql`ALTER TABLE factory_linear_event_receipts ADD COLUMN IF NOT EXISTS owner_id TEXT
      CHECK (owner_id IS NULL OR char_length(owner_id) <= 200)`.execute(trx);
    await sql`CREATE INDEX IF NOT EXISTS factory_linear_event_receipts_pending ON factory_linear_event_receipts(delivery_claimed_until)
      WHERE encrypted_event IS NOT NULL`.execute(trx);
    await sql`CREATE TABLE IF NOT EXISTS factory_linear_activity_intents (
      organization_id TEXT NOT NULL CHECK (char_length(organization_id) <= 128),
      client_message_id TEXT NOT NULL CHECK (char_length(client_message_id) <= 128),
      owner_id TEXT NOT NULL CHECK (char_length(owner_id) <= 200),
      session_id TEXT CHECK (char_length(session_id) <= 128),
      activity_id TEXT CHECK (char_length(activity_id) <= 128),
      state TEXT NOT NULL CHECK (state IN ('prepared','sent')),
      created_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (organization_id, client_message_id)
    )`.execute(trx);
    await sql`ALTER TABLE factory_linear_activity_intents ADD COLUMN IF NOT EXISTS claimed_until TIMESTAMPTZ`.execute(trx);
    await sql`CREATE INDEX IF NOT EXISTS factory_linear_activity_intents_age ON factory_linear_activity_intents(created_at)`.execute(trx);
    await sql`CREATE INDEX IF NOT EXISTS factory_linear_activity_intents_owner ON factory_linear_activity_intents(owner_id)`.execute(trx);
  });
}

/**
 * Account deletion: erase everything the Linear agent holds for an owner
 * (installations with their sealed tokens, OAuth states, event receipts and
 * activity intents). Run inside the deletion transaction; the tables carry no
 * foreign key to `users`, so nothing cascades.
 */
export async function eraseFactoryLinearOwnerData(db: Kysely<any>, ownerId: string): Promise<void> {
  await sql`DELETE FROM factory_linear_event_receipts WHERE organization_id IN
    (SELECT organization_id FROM factory_linear_installations WHERE owner_id = ${ownerId}) OR owner_id = ${ownerId}`.execute(db);
  await sql`DELETE FROM factory_linear_activity_intents WHERE owner_id = ${ownerId}`.execute(db);
  await sql`DELETE FROM factory_linear_oauth_states WHERE owner_id = ${ownerId}`.execute(db);
  await sql`DELETE FROM factory_linear_installations WHERE owner_id = ${ownerId}`.execute(db);
}
