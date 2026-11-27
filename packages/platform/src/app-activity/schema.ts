import { sql, type ColumnType, type Kysely, type Transaction } from 'kysely';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';

/** Bump with every schema change: the runner skips a scope whose generation is already recorded. */
export const APP_ACTIVITY_SCHEMA_REVISION = { generation: 1, fingerprint: 'app-share-activity-v1' } as const;

/** Any platform Kysely handle: these tables share the platform database with their callers' schemas. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyDb = Kysely<any> | Transaction<any>;

type Day = ColumnType<string, string, string>;
type Count = ColumnType<string | number, number | undefined, number>;
type Timestamp = ColumnType<Date, Date, Date>;

export type AppShareSource = 'org' | 'invited' | 'public';
export type AppShareViewerSource = Exclude<AppShareSource, 'public'>;

export interface AppShareActivityDailyTable {
  owner_id: string;
  app_ref: string;
  day: Day;
  source: AppShareSource;
  opens: Count;
  /** Public rows only: distinct visitor hashes admitted for this day, never above the cap. */
  unique_visitors: Count;
  /** Public rows only: a new visitor arrived after the cap, so the UI shows "10,000+". */
  unique_capped: ColumnType<boolean, boolean | undefined, boolean>;
}

export interface AppShareViewerStatsTable {
  owner_id: string;
  app_ref: string;
  source: AppShareViewerSource;
  viewer_id: string;
  /** The organization whose membership admitted an `org` viewer; null for invited viewers. */
  organization_id: string | null;
  opens: Count;
  first_at: Timestamp;
  last_at: Timestamp;
}

export interface AppShareUniqueDailyTable {
  owner_id: string;
  app_ref: string;
  day: Day;
  source: 'public';
  visitor_hash: string;
}

export interface AppShareReferrerDailyTable {
  owner_id: string;
  app_ref: string;
  day: Day;
  referrer_host: string;
  views: Count;
}

export interface AppShareVisitorSaltsTable {
  day: Day;
  salt: Buffer;
  created_at: Timestamp;
}

export interface AppActivityDatabase {
  app_share_activity_daily: AppShareActivityDailyTable;
  app_share_viewer_stats: AppShareViewerStatsTable;
  app_share_unique_daily: AppShareUniqueDailyTable;
  app_share_referrer_daily: AppShareReferrerDailyTable;
  app_share_visitor_salts: AppShareVisitorSaltsTable;
}

const OWNER = sql`owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 255)`;
// `<runtimeId>/<appSlug>`: runtime ids are at most 128 characters and app slugs at most 256.
const APP_REF = sql`app_ref TEXT NOT NULL CHECK (char_length(app_ref) BETWEEN 3 AND 385)`;

export async function migrateAppActivity(db: PlatformMigrationExecutor): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS app_share_activity_daily (
    ${OWNER}, ${APP_REF}, day DATE NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('org','invited','public')),
    opens BIGINT NOT NULL DEFAULT 0 CHECK (opens >= 0),
    unique_visitors INTEGER NOT NULL DEFAULT 0 CHECK (unique_visitors BETWEEN 0 AND 10000),
    unique_capped BOOLEAN NOT NULL DEFAULT false,
    PRIMARY KEY (owner_id, app_ref, day, source)
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS app_share_activity_daily_day_idx ON app_share_activity_daily(day)`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS app_share_viewer_stats (
    ${OWNER}, ${APP_REF},
    source TEXT NOT NULL CHECK (source IN ('org','invited')),
    viewer_id TEXT NOT NULL CHECK (char_length(viewer_id) BETWEEN 1 AND 255),
    organization_id TEXT CHECK (organization_id IS NULL OR char_length(organization_id) BETWEEN 1 AND 128),
    opens BIGINT NOT NULL DEFAULT 0 CHECK (opens >= 0),
    first_at TIMESTAMPTZ NOT NULL, last_at TIMESTAMPTZ NOT NULL CHECK (last_at >= first_at),
    CHECK ((source = 'org') = (organization_id IS NOT NULL)),
    PRIMARY KEY (owner_id, app_ref, source, viewer_id)
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS app_share_viewer_stats_recent_idx
    ON app_share_viewer_stats(owner_id, app_ref, last_at DESC, source, viewer_id)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS app_share_viewer_stats_viewer_idx
    ON app_share_viewer_stats(viewer_id, organization_id)`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS app_share_unique_daily (
    ${OWNER}, ${APP_REF}, day DATE NOT NULL,
    source TEXT NOT NULL CHECK (source = 'public'),
    visitor_hash CHAR(64) NOT NULL CHECK (visitor_hash ~ '^[a-f0-9]{64}$'),
    PRIMARY KEY (owner_id, app_ref, day, source, visitor_hash)
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS app_share_unique_daily_day_idx ON app_share_unique_daily(day)`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS app_share_referrer_daily (
    ${OWNER}, ${APP_REF}, day DATE NOT NULL,
    referrer_host TEXT NOT NULL CHECK (char_length(referrer_host) BETWEEN 1 AND 253),
    views BIGINT NOT NULL DEFAULT 0 CHECK (views >= 0),
    PRIMARY KEY (owner_id, app_ref, day, referrer_host)
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS app_share_referrer_daily_day_idx ON app_share_referrer_daily(day)`.execute(db);
  // One random salt per UTC day. It is deleted once the day ends, so hashes cannot be linked across days.
  await sql`CREATE TABLE IF NOT EXISTS app_share_visitor_salts (
    day DATE PRIMARY KEY,
    salt BYTEA NOT NULL CHECK (octet_length(salt) = 32),
    created_at TIMESTAMPTZ NOT NULL
  )`.execute(db);
}
