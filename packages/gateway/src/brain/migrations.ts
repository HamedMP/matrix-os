import { sql, type Kysely, type Transaction } from "kysely";
import { migrateGoogleProvenance } from "../google-data/provenance/index.js";
import type { BrainDatabase } from "./database.js";

/** Fixed advisory key for Brain schema changes; distinct from every other owner-database bootstrap. */
const BRAIN_MIGRATION_LOCK = 278_500_701;

interface BrainMigration {
  id: string;
  up(trx: Transaction<BrainDatabase>): Promise<void>;
}

/**
 * Ordered, idempotent steps. Each layer adds only the tables it uses; a step is never edited
 * after it ships (add a new step instead), so older and newer host bundles agree on what ran.
 */
export const BRAIN_MIGRATIONS: readonly BrainMigration[] = [
  {
    id: "0001_vault",
    async up(trx) {
      await sql`CREATE TABLE IF NOT EXISTS brain_settings (
        owner_id text PRIMARY KEY,
        paused_at timestamptz,
        ask_route jsonb,
        revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`.execute(trx);
      await sql`CREATE TABLE IF NOT EXISTS brain_sources (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        scope_kind text NOT NULL CHECK (scope_kind IN ('personal', 'company')),
        scope_id text NOT NULL,
        kind text NOT NULL,
        connection_id text,
        consent jsonb NOT NULL DEFAULT '{}'::jsonb,
        status text NOT NULL DEFAULT 'active',
        cursor text,
        last_sync_at timestamptz,
        acl_status text,
        acl_synced_at timestamptz,
        item_count integer NOT NULL DEFAULT 0 CHECK (item_count >= 0),
        error_code text,
        owner_member_id text,
        forget_after timestamptz,
        revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
        created_at timestamptz NOT NULL DEFAULT now()
      )`.execute(trx);
      await sql`CREATE UNIQUE INDEX IF NOT EXISTS brain_sources_scope_kind
        ON brain_sources (scope_kind, scope_id, kind)`.execute(trx);
      await sql`CREATE TABLE IF NOT EXISTS brain_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        source_id uuid NOT NULL REFERENCES brain_sources(id) ON DELETE CASCADE,
        scope_id text NOT NULL,
        external_id text NOT NULL,
        kind text NOT NULL,
        title text NOT NULL,
        body text NOT NULL CHECK (octet_length(body) <= 65536),
        path text,
        permalink text,
        computer_id text,
        occurred_at timestamptz NOT NULL,
        content_hash text NOT NULL,
        acl_principals text[] NOT NULL DEFAULT '{}',
        space_id text,
        google_origin boolean NOT NULL DEFAULT false,
        search tsvector GENERATED ALWAYS AS (
          setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
          setweight(to_tsvector('english', coalesce(body, '')), 'B')
        ) STORED,
        deleted_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (source_id, external_id)
      )`.execute(trx);
      await sql`CREATE INDEX IF NOT EXISTS brain_items_search ON brain_items USING gin (search) WHERE deleted_at IS NULL`.execute(trx);
      await sql`CREATE INDEX IF NOT EXISTS brain_items_acl ON brain_items USING gin (acl_principals) WHERE deleted_at IS NULL`.execute(trx);
      await sql`CREATE TABLE IF NOT EXISTS brain_links (
        from_item_id uuid NOT NULL REFERENCES brain_items(id) ON DELETE CASCADE,
        kind text NOT NULL CHECK (kind IN ('wikilink', 'mention', 'unlinked', 'derived')),
        to_target text NOT NULL,
        to_item_id uuid REFERENCES brain_items(id) ON DELETE SET NULL,
        PRIMARY KEY (from_item_id, kind, to_target)
      )`.execute(trx);
      await sql`CREATE INDEX IF NOT EXISTS brain_links_to_target ON brain_links (to_target)`.execute(trx);
      await sql`CREATE TABLE IF NOT EXISTS brain_events (
        seq bigserial PRIMARY KEY,
        owner_id text NOT NULL,
        type text NOT NULL,
        payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 4096),
        created_at timestamptz NOT NULL DEFAULT now()
      )`.execute(trx);
      await sql`CREATE INDEX IF NOT EXISTS brain_events_owner_seq ON brain_events (owner_id, seq)`.execute(trx);
    },
  },
  {
    id: "0002_captures",
    async up(trx) {
      await sql`CREATE TABLE IF NOT EXISTS brain_captures (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id text NOT NULL,
        client_capture_id uuid NOT NULL,
        channel text NOT NULL,
        text text NOT NULL CHECK (octet_length(text) <= 8192),
        target_path text NOT NULL,
        local_date date NOT NULL,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'saved', 'undone')),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (owner_id, client_capture_id)
      )`.execute(trx);
      await sql`CREATE INDEX IF NOT EXISTS brain_captures_owner_date ON brain_captures (owner_id, local_date, created_at)`.execute(trx);
    },
  },
  {
    id: "0003_onboarding",
    async up(trx) {
      await sql`CREATE TABLE IF NOT EXISTS brain_onboarding_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id text NOT NULL,
        stage text NOT NULL,
        noted jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (octet_length(noted::text) <= 32768),
        transcript jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (octet_length(transcript::text) <= 196608),
        noted_by jsonb NOT NULL,
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'expired')),
        revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
        started_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL
      )`.execute(trx);
      await sql`CREATE UNIQUE INDEX IF NOT EXISTS brain_onboarding_one_active ON brain_onboarding_sessions (owner_id) WHERE status = 'active'`.execute(trx);
    },
  },
  {
    id: "0004_suggestions",
    async up(trx) {
      await sql`CREATE TABLE IF NOT EXISTS brain_suggestions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id uuid NOT NULL REFERENCES brain_onboarding_sessions(id) ON DELETE CASCADE,
        owner_id text NOT NULL,
        kind text NOT NULL CHECK (kind IN ('app')),
        key text NOT NULL,
        payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 2048),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
        previous_status text,
        undo_until timestamptz,
        revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (session_id, kind, key)
      )`.execute(trx);
    },
  },
  {
    id: "0005_entities",
    async up(trx) {
      await sql`CREATE TABLE IF NOT EXISTS brain_entities (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id text NOT NULL,
        kind text NOT NULL CHECK (kind IN ('person', 'subscription', 'important_date', 'recurring')),
        key text NOT NULL CHECK (octet_length(key) <= 400),
        status text NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate', 'confirmed', 'dismissed')),
        data jsonb NOT NULL CHECK (octet_length(data::text) <= 4096),
        evidence jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_array_length(evidence) <= 8),
        note_path text,
        revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz,
        UNIQUE (owner_id, key)
      )`.execute(trx);
      await sql`CREATE INDEX IF NOT EXISTS brain_entities_owner_kind ON brain_entities (owner_id, kind, status) WHERE deleted_at IS NULL`.execute(trx);
    },
  },
  {
    id: "0006_entities_owner_edited",
    async up(trx) {
      // Set by an owner correction; extraction never overwrites an edited entity.
      await sql`ALTER TABLE brain_entities ADD COLUMN IF NOT EXISTS owner_edited boolean NOT NULL DEFAULT false`.execute(trx);
    },
  },
  {
    id: "0007_app_links",
    async up(trx) {
      // Which names Brain already added to a personal app: the database-enforced key that makes those
      // inserts idempotent (the app tables themselves have no unique key to conflict on).
      await sql`CREATE TABLE IF NOT EXISTS brain_app_links (
        app text NOT NULL CHECK (app IN ('brain-people', 'brain-subscriptions')),
        name_key text NOT NULL CHECK (octet_length(name_key) <= 400),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (app, name_key)
      )`.execute(trx);
    },
  },
  {
    id: "0008_full_text_search",
    async up(trx) {
      // Notes up to 1 MiB are accepted, so search covers all of it: `body` stays the 64 KiB preview,
      // `search_text` holds the full text of longer notes, and the vector is rebuilt over either.
      // One statement, keyed on the new column, so a repeated run never drops the rebuilt vector.
      await sql`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns
            WHERE table_schema = current_schema() AND table_name = 'brain_items' AND column_name = 'search_text') THEN
          ALTER TABLE brain_items ADD COLUMN search_text text CHECK (octet_length(search_text) <= 1048576);
          DROP INDEX IF EXISTS brain_items_search;
          ALTER TABLE brain_items DROP COLUMN IF EXISTS search;
          ALTER TABLE brain_items ADD COLUMN search tsvector GENERATED ALWAYS AS (
            setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
            setweight(to_tsvector('english', coalesce(search_text, body, '')), 'B')
          ) STORED;
          CREATE INDEX brain_items_search ON brain_items USING gin (search) WHERE deleted_at IS NULL;
          -- Notes indexed before this step stopped at the 64 KiB preview: blank their hash so the next
          -- reconcile re-reads them and fills search_text (reindexing is keyed on the content hash).
          UPDATE brain_items SET content_hash = '' WHERE octet_length(body) >= 65000 AND deleted_at IS NULL;
        END IF;
      END $$`.execute(trx);
    },
  },
  {
    id: "0009_events_swept_seq",
    async up(trx) {
      // The highest event seq retention removed for the owner. A cursor below it must resync, even
      // when no event row is left to show the gap.
      await sql`ALTER TABLE brain_settings ADD COLUMN IF NOT EXISTS events_swept_seq bigint CHECK (events_swept_seq >= 0)`.execute(trx);
    },
  },
  {
    id: "0010_item_passages",
    async up(trx) {
      // One search vector per note stops counting word positions at 16,383 and keeps 256 positions
      // per word, so a phrase late in a long note was not found. Notes longer than the 64 KiB preview
      // are also indexed as bounded, overlapping passages, each with its own vector; a phrase is
      // matched within a passage, and the matching passage is the search snippet.
      await sql`CREATE TABLE IF NOT EXISTS brain_item_passages (
        item_id uuid NOT NULL REFERENCES brain_items(id) ON DELETE CASCADE,
        seq integer NOT NULL CHECK (seq >= 0),
        content text NOT NULL CHECK (octet_length(content) <= 16384),
        search tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
        PRIMARY KEY (item_id, seq)
      )`.execute(trx);
      await sql`CREATE INDEX IF NOT EXISTS brain_item_passages_search ON brain_item_passages USING gin (search)`.execute(trx);
      // Long notes indexed before this step have no passages: blank their hash so the next
      // reconcile re-reads them (reindexing is keyed on the content hash).
      await sql`UPDATE brain_items SET content_hash = ''
        WHERE deleted_at IS NULL AND (search_text IS NOT NULL OR octet_length(body) >= 65000)
          AND NOT EXISTS (SELECT 1 FROM brain_item_passages p WHERE p.item_id = brain_items.id)`.execute(trx);
    },
  },
  {
    id: "0011_confirmed_people",
    async up(trx) {
      // Older sessions have no trustworthy snapshot of what the owner reviewed.
      await sql`ALTER TABLE brain_onboarding_sessions ADD COLUMN IF NOT EXISTS confirmed_people jsonb`.execute(trx);
    },
  },
  {
    id: "0011_personal_source_jobs",
    async up(trx) {
      await sql`ALTER TABLE brain_items ADD COLUMN source_doc jsonb`.execute(trx);
      await sql`CREATE TABLE brain_source_jobs (
        source_id uuid PRIMARY KEY REFERENCES brain_sources(id) ON DELETE CASCADE,
        checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb,
        started_at timestamptz NOT NULL,
        progressed_at timestamptz NOT NULL,
        lease_until timestamptz,
        discovered integer NOT NULL DEFAULT 0 CHECK (discovered >= 0),
        revision integer NOT NULL DEFAULT 1 CHECK (revision > 0)
      )`.execute(trx);
    },
  },
  {
    id: "0012_personal_source_forget",
    async up(trx) {
      await sql`ALTER TABLE brain_sources ADD COLUMN forget_previous_status text, ADD COLUMN forget_lease_until timestamptz`.execute(trx);
      await sql`CREATE TABLE brain_source_artifacts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        source_id uuid NOT NULL REFERENCES brain_sources(id) ON DELETE CASCADE,
        kind text NOT NULL CHECK (kind IN ('app', 'note', 'reminder')),
        ref text NOT NULL CHECK (length(ref) BETWEEN 1 AND 1024),
        app text CHECK (app IN ('brain-people', 'brain-subscriptions')),
        CHECK ((kind = 'app') = (app IS NOT NULL)),
        UNIQUE NULLS NOT DISTINCT (source_id, kind, ref, app)
      )`.execute(trx);
    },
  },
  {
    id: "0012_positional_passages",
    async up(trx) {
      // Rebuild passages for notes that may have exceeded the vector's position budget.
      await sql`UPDATE brain_items SET content_hash = ''
        WHERE source_id IN (SELECT id FROM brain_sources WHERE kind = 'vault')
          AND deleted_at IS NULL AND char_length(coalesce(search_text, body)) > 510`.execute(trx);
    },
  },
  {
    id: "0013_personal_source_google_provenance",
    async up(trx) {
      await migrateGoogleProvenance<BrainDatabase>(trx);
      await sql`ALTER TABLE brain_sources ADD COLUMN forget_revoke boolean NOT NULL DEFAULT true`.execute(trx);
      await sql`ALTER TABLE brain_entities ADD COLUMN google_source_id uuid REFERENCES brain_sources(id)`.execute(trx);
      await sql`CREATE INDEX brain_entities_google_source ON brain_entities (google_source_id) WHERE google_source_id IS NOT NULL`.execute(trx);
      await sql`ALTER TABLE brain_source_artifacts ADD COLUMN write_until timestamptz, ADD COLUMN name_key text`.execute(trx);
    },
  },
  {
    id: "0014_personal_source_retries",
    async up(trx) {
      await sql`ALTER TABLE brain_source_jobs ADD COLUMN retry_at timestamptz,
        ADD COLUMN timeout_attempts integer NOT NULL DEFAULT 0 CHECK (timeout_attempts BETWEEN 0 AND 3)`.execute(trx);
    },
  },
  {
    id: "0015_personal_source_consent_origin",
    async up(trx) {
      await sql`ALTER TABLE brain_sources ADD COLUMN google_origin_id text`.execute(trx);
    },
  },
  {
    id: "0016_personal_source_consent_id",
    async up(trx) {
      await sql`ALTER TABLE brain_sources ADD COLUMN google_consent_id uuid`.execute(trx);
    },
  },
  {
    id: "0017_personal_source_retired_kind",
    async up(trx) {
      await sql`ALTER TABLE brain_sources ADD COLUMN retired_kind text CHECK (retired_kind IN ('gmail', 'calendar'))`.execute(trx);
    },
  },
  {
    id: "0018_onboarding_entity_people",
    async up(trx) {
      await sql`ALTER TABLE brain_onboarding_sessions ADD COLUMN confirmed_entity_people jsonb NOT NULL DEFAULT '[]'::jsonb`.execute(trx);
    },
  },
  {
    id: "0019_personal_source_retention",
    async up(trx) {
      await sql`CREATE INDEX IF NOT EXISTS google_copy_brain_expiry
        ON google_copy_registry (owner_id, retention_deadline)
        WHERE kind = 'derived' AND entity_ref LIKE 'brain-%' AND state <> 'deleted'`.execute(trx);
    },
  },
  {
    id: "0020_require_consent_for_unbound_source_jobs",
    async up(trx) {
      // Old checkpoints contain scopes and a cursor. Resuming them requires the original grant,
      // which an account-only source cannot establish from the provider's current consent.
      await sql`UPDATE brain_sources SET status = 'consent_required', revision = revision + 1
        WHERE scope_kind = 'personal' AND kind IN ('gmail', 'calendar') AND status IN ('queued', 'running')
          AND google_origin_id IS NULL`.execute(trx);
    },
  },
  {
    id: "0021_tracked_file_move_intents",
    async up(trx) {
      await sql`CREATE TABLE brain_file_move_intents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id text NOT NULL,
        from_path text NOT NULL CHECK (octet_length(from_path) BETWEEN 1 AND 1024),
        to_path text NOT NULL CHECK (octet_length(to_path) BETWEEN 1 AND 1024),
        disk_identity text NOT NULL,
        refs jsonb NOT NULL CHECK (jsonb_typeof(refs) = 'array' AND jsonb_array_length(refs) BETWEEN 1 AND 1024),
        UNIQUE (owner_id, from_path), UNIQUE (owner_id, to_path)
      )`.execute(trx);
    },
  },
  {
    id: "0022_derived_note_publication",
    async up(trx) {
      // NULL denotes a historical artifact whose writer did not record its publication outcome.
      await sql`ALTER TABLE brain_source_artifacts ADD COLUMN note_publication text
        CHECK (kind = 'note' AND note_publication IN ('prepared', 'publishing', 'published') OR note_publication IS NULL),
        ADD COLUMN note_base_etag text`.execute(trx);
    },
  },
];

// Single-connection owner databases cannot start overlapping transactions on the same handle.
const bootstrapping = new WeakMap<Kysely<BrainDatabase>, Promise<{ applied: string[] }>>();

/**
 * Runs pending steps under one transaction-scoped advisory lock, so concurrent boots serialize and
 * each step runs once. The caller owns the pool and its shutdown.
 */
export async function bootstrapBrainDatabase(db: Kysely<BrainDatabase>, options: { timeoutMs?: number } = {}): Promise<{ applied: string[] }> {
  const running = bootstrapping.get(db);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new AbortController();
  const timeoutMs = options.timeoutMs;
  const work = running ?? db.transaction().execute(async (trx) => {
    deadline.signal.throwIfAborted();
    if (timeoutMs !== undefined) {
      // Bound the SQL wait too, so a held lock does not pin an owner pool connection.
      await sql`SELECT set_config('statement_timeout', ${String(timeoutMs)}, true)`.execute(trx);
    }
    await sql`SELECT pg_advisory_xact_lock(${BRAIN_MIGRATION_LOCK})`.execute(trx);
    await sql`CREATE TABLE IF NOT EXISTS brain_schema_migrations (
      id text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`.execute(trx);
    const done = new Set((await trx.selectFrom("brain_schema_migrations").select("id").execute()).map((row) => row.id));
    const applied: string[] = [];
    for (const migration of BRAIN_MIGRATIONS) {
      if (done.has(migration.id)) continue;
      deadline.signal.throwIfAborted();
      await migration.up(trx);
      await trx.insertInto("brain_schema_migrations").values({ id: migration.id }).onConflict((oc) => oc.column("id").doNothing()).execute();
      applied.push(migration.id);
    }
    deadline.signal.throwIfAborted();
    return { applied };
  }).finally(() => { bootstrapping.delete(db); });
  if (!running) bootstrapping.set(db, work);
  // Also bound pool acquisition and drivers that do not honor a server-side statement timeout.
  const timeout = timeoutMs === undefined ? null : new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error("Brain migration timed out");
      deadline.abort(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    const result = await (timeout ? Promise.race([work, timeout]) : work);
    return running ? { applied: [] } : result;
  } finally {
    clearTimeout(timer);
  }
}
