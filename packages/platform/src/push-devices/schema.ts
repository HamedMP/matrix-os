/**
 * Spec 652 C1: the platform push device registry.
 *
 * `push_devices` matches the spec's Platform Postgres block. `push_rate_windows`
 * holds the per-scope fixed-window counters: C1 uses `register:<clerkUserId>`,
 * and C3 adds its relay scopes. Both live under their own migration scope, so
 * a new push table never moves the core platform schema generation.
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

export interface PushRateWindowsTable {
  scope: string;
  window_start: Timestamp;
  count: number;
}

export interface PushDevicesDatabase {
  push_devices: PushDevicesTable;
  push_rate_windows: PushRateWindowsTable;
}

/** Bump the generation (and fingerprint) whenever `migratePushDevices` changes. */
export const PUSH_DEVICES_SCHEMA_REVISION = { generation: 1, fingerprint: 'push-devices-registry-v1' } as const;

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

  await sql`
    CREATE TABLE IF NOT EXISTS push_rate_windows (
      scope        text NOT NULL,
      window_start timestamptz NOT NULL,
      count        integer NOT NULL,
      PRIMARY KEY (scope, window_start)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS push_rate_windows_start ON push_rate_windows (window_start)`.execute(db);
}

/**
 * The platform database seen through the push tables: one database, a narrower
 * table map (Kysely table maps are invariant, hence the cast).
 */
export function pushDevicesView(db: { kysely: Kysely<PlatformDatabase> }): Kysely<PushDevicesDatabase> {
  return db.kysely as unknown as Kysely<PushDevicesDatabase>;
}
