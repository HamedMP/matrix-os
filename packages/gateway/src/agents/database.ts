/**
 * Owner Postgres schema for agents orchestration (spec 2782 Data model). Stacks
 * A, B and C land in parallel, so the runner applies every missing version in
 * ascending order, not "everything above the max". Versions are additive only:
 * an older host bundle keeps using the tables it knows.
 */
import { sql, type ColumnType, type Kysely, type Transaction } from "kysely";

type Timestamp = ColumnType<Date, Date | string, Date | string>;

export interface AgentEventsTable {
  owner_id: string;
  seq: ColumnType<string, never, never>;
  type: string;
  subject_kind: string;
  subject_id: string;
  revision: number;
  payload: ColumnType<unknown, string, string>;
  created_at: ColumnType<Date, Date | string | undefined, never>;
}

export interface AgentInboxItemsTable {
  id: string;
  owner_id: string;
  source: string;
  source_ref: string;
  kind: string;
  state: string;
  revision: number;
  title: string;
  preview: string | null;
  harness: string | null;
  computer_id: string | null;
  target: ColumnType<unknown, string, string>;
  actions: ColumnType<unknown, string, string>;
  suggested_replies: ColumnType<unknown, string, string>;
  read_at: Timestamp | null;
  read_device: string | null;
  snoozed_until: Timestamp | null;
  last_seq: ColumnType<string, string | number, string | number>;
  created_at: Timestamp;
  updated_at: Timestamp;
  resolved_at: Timestamp | null;
}

interface AgentsSchemaMigrationsTable {
  version: number;
  name: string;
  applied_at: ColumnType<Date, never, never>;
}

export interface AgentsDatabase {
  agent_events: AgentEventsTable;
  agent_inbox_items: AgentInboxItemsTable;
  agents_schema_migrations: AgentsSchemaMigrationsTable;
}

export interface AgentsMigration {
  version: number;
  name: string;
  up(trx: Transaction<AgentsDatabase>): Promise<void>;
}

async function createEventsAndInbox(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`CREATE TABLE agent_events (
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    type text NOT NULL CHECK (char_length(type) <= 64),
    subject_kind text NOT NULL CHECK (char_length(subject_kind) <= 32),
    subject_id text NOT NULL CHECK (char_length(subject_id) <= 400),
    revision integer NOT NULL CHECK (revision >= 0),
    payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 8192),
    created_at timestamptz NOT NULL DEFAULT now()
  )`.execute(trx);
  await sql`CREATE INDEX agent_events_owner_seq ON agent_events(owner_id, seq)`.execute(trx);
  await sql`CREATE INDEX agent_events_created ON agent_events(created_at)`.execute(trx);
  await sql`CREATE TABLE agent_inbox_items (
    id uuid PRIMARY KEY,
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    source text NOT NULL CHECK (source ~ '^[a-z][a-z0-9_]{0,31}$'),
    source_ref text NOT NULL CHECK (char_length(source_ref) BETWEEN 1 AND 160),
    kind text NOT NULL CHECK (char_length(kind) <= 80),
    state text NOT NULL CHECK (state IN ('open','resolved','dismissed','expired','snoozed')),
    revision integer NOT NULL CHECK (revision >= 1),
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
    preview text CHECK (char_length(preview) <= 180),
    harness text CHECK (char_length(harness) <= 32),
    computer_id text CHECK (char_length(computer_id) <= 128),
    target jsonb NOT NULL,
    actions jsonb NOT NULL CHECK (jsonb_array_length(actions) <= 4),
    suggested_replies jsonb NOT NULL CHECK (jsonb_array_length(suggested_replies) <= 3),
    read_at timestamptz,
    read_device text CHECK (char_length(read_device) <= 64),
    snoozed_until timestamptz,
    last_seq bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    resolved_at timestamptz,
    UNIQUE (owner_id, source, source_ref)
  )`.execute(trx);
  await sql`CREATE INDEX agent_inbox_items_open ON agent_inbox_items(owner_id, updated_at DESC, id)
    WHERE state IN ('open','snoozed')`.execute(trx);
  await sql`CREATE INDEX agent_inbox_items_resolved ON agent_inbox_items(resolved_at)
    WHERE state IN ('resolved','dismissed','expired')`.execute(trx);
}

/** Each version belongs to exactly one layer (A1 v1, A2 v2, A3 v3, A4 v4, A6 v5, B1 v6, C5 v7). */
export const AGENTS_MIGRATIONS: readonly AgentsMigration[] = [
  { version: 1, name: "events_and_inbox", up: createEventsAndInbox },
];

const SCHEMA_LOCK = "matrix-agents-schema";

/**
 * Applies every missing version, in ascending order, inside one transaction that
 * takes the schema advisory lock before any DDL, so concurrent gateways apply each
 * version once.
 */
export async function bootstrapAgentsDatabase(
  db: Kysely<AgentsDatabase>,
  migrations: readonly AgentsMigration[] = AGENTS_MIGRATIONS,
): Promise<{ applied: number[] }> {
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${SCHEMA_LOCK}, 0))`.execute(trx);
    await sql`
      CREATE TABLE IF NOT EXISTS agents_schema_migrations (
        version INTEGER PRIMARY KEY CHECK (version > 0),
        name TEXT NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{0,63}$'),
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(trx);
    const done = new Set(
      (await trx.selectFrom("agents_schema_migrations").select("version").execute()).map((row) => row.version),
    );
    const applied: number[] = [];
    for (const migration of [...migrations].sort((a, b) => a.version - b.version)) {
      if (done.has(migration.version)) continue;
      await migration.up(trx);
      await trx.insertInto("agents_schema_migrations").values({ version: migration.version, name: migration.name }).execute();
      applied.push(migration.version);
    }
    return { applied };
  });
}
