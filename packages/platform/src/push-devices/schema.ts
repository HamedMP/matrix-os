/**
 * Spec 652 C1 and C3: the platform push device registry and relay.
 *
 * `push_devices` and `push_sends` match the spec's Platform Postgres block.
 * `push_rate_windows` holds the per-scope fixed-window counters: C1 uses
 * `register:<clerkUserId>`, and the C3 relay uses `push:<handle>` and
 * `dismiss:<handle>`. `push_device_removals` keeps, for 31 days, the hash of
 * each phone whose row was removed, with no account (spec 652 AC-21). A delete
 * trigger on `push_devices` writes it, so every delete leaves one, whichever
 * platform build runs it. All live under their own migration scope, so a new
 * push table never moves the core platform schema generation.
 */
import { sql, type ColumnType, type Kysely } from 'kysely';
import type { PlatformDatabase } from '../db.js';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';

type Timestamp = ColumnType<Date, Date | string, Date | string>;

export interface PushDevicesTable {
  id: string;
  clerk_user_id: string;
  kind: 'expo' | 'webpush';
  token: string;
  /** Expo only: SHA-256 (lowercase hex) of the phone's push identity. */
  identity_hash: string | null;
  p256dh: string | null;
  auth: string | null;
  platform: string;
  label: string;
  app_version: string | null;
  created_at: Timestamp;
  last_seen_at: Timestamp;
  disabled_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
}

/** A phone whose registry row was removed: only its identity hash and when (spec 652 AC-21). */
export interface PushDeviceRemovalsTable {
  identity_hash: string;
  removed_at: Timestamp;
}

export interface PushRateWindowsTable {
  scope: string;
  window_start: Timestamp;
  count: number;
}

export type PushSendStatus = 'queued' | 'accepted' | 'error' | 'receipt_ok' | 'receipt_error';

export interface PushSendsTable {
  id: string;
  clerk_user_id: string;
  handle: string;
  event_id: string;
  device_id: string;
  ticket_id: string | null;
  status: PushSendStatus;
  created_at: Timestamp;
}

export interface PushDevicesDatabase {
  push_device_removals: PushDeviceRemovalsTable;
  push_devices: PushDevicesTable;
  push_rate_windows: PushRateWindowsTable;
  push_sends: PushSendsTable;
}

/**
 * Bump the generation (and fingerprint) whenever `migratePushDevices` changes.
 * Generation 1 (C1) created the registry; generation 2 (C3) adds `push_sends`;
 * generation 3 (C4) indexes identity hashes for the relay's ownership check;
 * generation 4 (C4) adds `push_device_removals`; generation 5 (C4) writes its marks
 * from a delete trigger.
 */
export const PUSH_DEVICES_SCHEMA_REVISION = { generation: 5, fingerprint: 'push-devices-relay-v5' } as const;

const PUSH_DEVICE_REMOVAL_TRIGGER = 'push_devices_mark_removed';
const PUSH_DEVICE_REMOVAL_FUNCTION = 'mark_push_device_removed';
/** Stamped with the database's clock. A later removal never shortens a mark. */
const PUSH_DEVICE_REMOVAL_BODY = `
BEGIN
  IF OLD.identity_hash IS NOT NULL THEN
    INSERT INTO push_device_removals (identity_hash, removed_at) VALUES (OLD.identity_hash, now())
    ON CONFLICT (identity_hash) DO UPDATE
      SET removed_at = GREATEST(push_device_removals.removed_at, EXCLUDED.removed_at);
  END IF;
  RETURN NULL;
END;
`;

export async function migratePushDevices(db: PlatformMigrationExecutor): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS push_devices (
      id            uuid PRIMARY KEY,
      clerk_user_id text NOT NULL,
      kind          text NOT NULL CHECK (kind IN ('expo','webpush')),
      token         text NOT NULL,
      identity_hash text CHECK (identity_hash ~ '^[0-9a-f]{64}$'),
      p256dh        text, auth text,
      platform      text NOT NULL, label text NOT NULL, app_version text,
      created_at    timestamptz NOT NULL DEFAULT now(),
      last_seen_at  timestamptz NOT NULL DEFAULT now(),
      disabled_at   timestamptz,
      UNIQUE (kind, token)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS push_devices_user ON push_devices (clerk_user_id) WHERE disabled_at IS NULL`.execute(db);
  // Retention sweep lookups (spec 652 Resource management).
  await sql`CREATE INDEX IF NOT EXISTS push_devices_unseen ON push_devices (last_seen_at) WHERE disabled_at IS NULL`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS push_devices_disabled ON push_devices (disabled_at) WHERE disabled_at IS NOT NULL`.execute(db);
  // C4: the relay looks up which listed phones another account holds (spec 652 AC-21).
  await sql`CREATE INDEX IF NOT EXISTS push_devices_identity ON push_devices (identity_hash) WHERE kind = 'expo'`.execute(db);

  // C4: every removed phone, by hash only, so no computer sends to it directly for 31 days (spec 652 AC-21).
  await sql`
    CREATE TABLE IF NOT EXISTS push_device_removals (
      identity_hash text PRIMARY KEY CHECK (identity_hash ~ '^[0-9a-f]{64}$'),
      removed_at    timestamptz NOT NULL
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS push_device_removals_removed_at ON push_device_removals (removed_at)`.execute(db);
  // The database marks every deleted row itself, so a platform build from before the marks, still
  // serving during a rollout or after a rollback, leaves one too.
  await sql`CREATE OR REPLACE FUNCTION ${sql.id(PUSH_DEVICE_REMOVAL_FUNCTION)}()
    RETURNS trigger LANGUAGE plpgsql AS $mark$${sql.raw(PUSH_DEVICE_REMOVAL_BODY)}$mark$`.execute(db);
  await sql`DROP TRIGGER IF EXISTS ${sql.id(PUSH_DEVICE_REMOVAL_TRIGGER)} ON push_devices`.execute(db);
  await sql`CREATE TRIGGER ${sql.id(PUSH_DEVICE_REMOVAL_TRIGGER)} AFTER DELETE ON push_devices FOR EACH ROW
    EXECUTE FUNCTION ${sql.id(PUSH_DEVICE_REMOVAL_FUNCTION)}()`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS push_rate_windows (
      scope        text NOT NULL,
      window_start timestamptz NOT NULL,
      count        integer NOT NULL,
      PRIMARY KEY (scope, window_start)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS push_rate_windows_start ON push_rate_windows (window_start)`.execute(db);

  // C3: one row per relayed event and device. The unique pair makes a repeated event a no-op.
  await sql`
    CREATE TABLE IF NOT EXISTS push_sends (
      id            uuid PRIMARY KEY,
      clerk_user_id text NOT NULL,
      handle        text NOT NULL,
      event_id      uuid NOT NULL,
      device_id     uuid NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
      ticket_id     text,
      status        text NOT NULL CHECK (status IN ('queued','accepted','error','receipt_ok','receipt_error')),
      created_at    timestamptz NOT NULL DEFAULT now(),
      UNIQUE (event_id, device_id)
    )
  `.execute(db);
  // Device deletion cascades, account erasure deletes by owner, retention deletes by age,
  // and the receipt job pages through accepted sends by age.
  await sql`CREATE INDEX IF NOT EXISTS push_sends_device ON push_sends (device_id)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS push_sends_owner ON push_sends (clerk_user_id)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS push_sends_created ON push_sends (created_at)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS push_sends_awaiting_receipt ON push_sends (created_at, id) WHERE status = 'accepted'`.execute(db);
}

/**
 * The platform database seen through the push tables: one database, a narrower
 * table map (Kysely table maps are invariant, hence the cast).
 */
export function pushDevicesView(db: { kysely: Kysely<PlatformDatabase> }): Kysely<PushDevicesDatabase> {
  return db.kysely as unknown as Kysely<PushDevicesDatabase>;
}
