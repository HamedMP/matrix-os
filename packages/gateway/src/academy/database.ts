import { sql, type ColumnType, type Kysely, type Transaction } from "kysely";

/** Owner Postgres tables for Matrix Academy (spec 2796 §12). Every row is scoped by `owner_id`. */
type Timestamp = ColumnType<Date, Date | string, Date | string>;
type Json = ColumnType<unknown, string, string>;

export interface AcademySettingsTable {
  owner_id: string;
  tutor_enabled: boolean;
  contribute_to_team: boolean;
  revision: number;
  updated_at: Timestamp;
}

export interface AcademyProgressTable {
  owner_id: string;
  lesson_id: string;
  track_id: string;
  points: number;
  from_history: boolean;
  done_at: Timestamp;
}

export interface AcademyRunsTable {
  id: string;
  owner_id: string;
  lesson_id: string;
  track_id: string;
  computer_id: string;
  project_slug: string | null;
  worktree_id: string | null;
  worktree: string;
  branch: string;
  status: string;
  last_check: Json | null;
  created_at: Timestamp;
  expires_at: Timestamp;
  updated_at: Timestamp;
}

export interface AcademyCertificatesTable {
  id: string;
  owner_id: string;
  track_id: string;
  track_title: string;
  track_version: number;
  holder_name: string;
  lesson_count: number;
  issued_at: Timestamp;
  state: string;
  public_slug: string | null;
  impact: Json;
}

export interface AcademyDismissedPicksTable {
  owner_id: string;
  pick_id: string;
  dismissed_at: Timestamp;
}

/** The latest AI Insights snapshot for the owner (written by the insights importer, read here). */
export interface AcademyInsightsTable {
  owner_id: string;
  snapshot: Json;
  computed_at: Timestamp;
}

export interface AcademyHistoryTable {
  owner_id: string;
  state: string;
  pct: number;
  eta_minutes: number | null;
  sources: Json;
  goal: string;
  updated_at: Timestamp;
}

export interface AcademyDatabase {
  academy_settings: AcademySettingsTable;
  academy_progress: AcademyProgressTable;
  academy_runs: AcademyRunsTable;
  academy_certificates: AcademyCertificatesTable;
  academy_dismissed_picks: AcademyDismissedPicksTable;
  academy_insights: AcademyInsightsTable;
  academy_history: AcademyHistoryTable;
  academy_schema_migrations: { id: string; applied_at: ColumnType<Date, never, never> };
}

/** Fixed advisory key for Academy schema changes; distinct from every other owner-database bootstrap. */
const ACADEMY_MIGRATION_LOCK = 279_600_801;

interface AcademyMigration {
  id: string;
  up(trx: Transaction<AcademyDatabase>): Promise<void>;
}

/** Ordered, idempotent steps. A step is never edited after it ships; add a new one instead. */
export const ACADEMY_MIGRATIONS: readonly AcademyMigration[] = [
  {
    id: "0001_academy",
    async up(trx) {
      await sql`CREATE TABLE IF NOT EXISTS academy_settings (
        owner_id text PRIMARY KEY,
        tutor_enabled boolean NOT NULL DEFAULT true,
        contribute_to_team boolean NOT NULL DEFAULT true,
        revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`.execute(trx);
      await sql`CREATE TABLE IF NOT EXISTS academy_progress (
        owner_id text NOT NULL,
        lesson_id text NOT NULL,
        track_id text NOT NULL,
        points integer NOT NULL CHECK (points >= 0),
        from_history boolean NOT NULL DEFAULT false,
        done_at timestamptz NOT NULL,
        PRIMARY KEY (owner_id, lesson_id)
      )`.execute(trx);
      await sql`CREATE TABLE IF NOT EXISTS academy_runs (
        id uuid PRIMARY KEY,
        owner_id text NOT NULL,
        lesson_id text NOT NULL,
        track_id text NOT NULL,
        computer_id text NOT NULL,
        project_slug text,
        worktree_id text,
        worktree text NOT NULL,
        branch text NOT NULL,
        status text NOT NULL CHECK (status IN ('starting', 'running', 'checking', 'kept', 'discarded', 'expired')),
        last_check jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`.execute(trx);
      await sql`CREATE INDEX IF NOT EXISTS academy_runs_owner_status ON academy_runs (owner_id, status, expires_at)`.execute(trx);
      await sql`CREATE TABLE IF NOT EXISTS academy_certificates (
        id uuid PRIMARY KEY,
        owner_id text NOT NULL,
        track_id text NOT NULL,
        track_title text NOT NULL,
        track_version integer NOT NULL,
        holder_name text NOT NULL,
        lesson_count integer NOT NULL,
        issued_at timestamptz NOT NULL,
        state text NOT NULL CHECK (state IN ('private', 'published', 'revoked')),
        public_slug text UNIQUE,
        impact jsonb NOT NULL DEFAULT '[]'::jsonb,
        UNIQUE (owner_id, track_id, track_version)
      )`.execute(trx);
      await sql`CREATE TABLE IF NOT EXISTS academy_dismissed_picks (
        owner_id text NOT NULL,
        pick_id text NOT NULL,
        dismissed_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (owner_id, pick_id)
      )`.execute(trx);
      await sql`CREATE TABLE IF NOT EXISTS academy_insights (
        owner_id text PRIMARY KEY,
        snapshot jsonb NOT NULL,
        computed_at timestamptz NOT NULL
      )`.execute(trx);
      await sql`CREATE TABLE IF NOT EXISTS academy_history (
        owner_id text PRIMARY KEY,
        state text NOT NULL CHECK (state IN ('idle', 'uploading', 'analyzing', 'ready', 'failed')),
        pct integer NOT NULL DEFAULT 0 CHECK (pct BETWEEN 0 AND 100),
        eta_minutes integer,
        sources jsonb NOT NULL DEFAULT '[]'::jsonb,
        goal text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`.execute(trx);
    },
  },
];

export async function bootstrapAcademyDatabase(db: Kysely<AcademyDatabase>): Promise<{ applied: string[] }> {
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(${ACADEMY_MIGRATION_LOCK})`.execute(trx);
    await sql`CREATE TABLE IF NOT EXISTS academy_schema_migrations (
      id text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`.execute(trx);
    const done = new Set((await trx.selectFrom("academy_schema_migrations").select("id").execute()).map((row) => row.id));
    const applied: string[] = [];
    for (const migration of ACADEMY_MIGRATIONS) {
      if (done.has(migration.id)) continue;
      await migration.up(trx);
      await trx.insertInto("academy_schema_migrations").values({ id: migration.id } as never).execute();
      applied.push(migration.id);
    }
    return { applied };
  });
}
