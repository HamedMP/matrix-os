/** Owner Postgres tables for the blackboard (spec 2797 → Persistence → Tables). */
import { sql, type ColumnType, type Kysely } from "kysely";

type Timestamp = ColumnType<Date | string, Date | string | undefined, Date | string>;
type Json = ColumnType<unknown, unknown, unknown>;

export interface BlackboardSpaceTable {
  owner_id: string;
  revision: ColumnType<number, number | undefined, number>;
  home_view_id: string | null;
  view_order: Json;
  theme: Json;
  composer: Json;
  recent_mutation_ids: Json;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface BlackboardViewTable {
  id: string;
  owner_id: string;
  kind: string;
  name: string;
  spec: Json;
  revision: ColumnType<number, number | undefined, number>;
  created_by: "owner" | "kernel";
  forked_from: string | null;
  recent_mutation_ids: Json;
  deleted_at: ColumnType<Date | string | null, Date | string | null | undefined, Date | string | null>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface BlackboardViewVersionTable {
  view_id: string;
  revision: number;
  ops: Json;
  inverse_ops: Json;
  snapshot: ColumnType<unknown | null, unknown | null | undefined, unknown | null>;
  summary: string;
  author: "owner" | "kernel";
  turn_id: string | null;
  created_at: Timestamp;
}

/** A risky App OS scope the owner approved for one view (spec 2797 → Security → Scopes). */
export interface BlackboardViewGrantTable {
  owner_id: string;
  view_id: string;
  scope: string;
  granted_at: Timestamp;
}

/** One compose turn, for history and cost reporting (spec 2797 → Tables). Prompts follow the chat retention rules. */
export interface BlackboardComposeTurnTable {
  id: string;
  owner_id: string;
  view_id: string | null;
  prompt: string;
  model: string;
  status: "running" | "waiting" | "done" | "failed" | "stopped";
  plan: ColumnType<unknown | null, unknown | null | undefined, unknown | null>;
  error_code: string | null;
  /** What the turn did, said or why it failed: the summary, the reply or the failure message. */
  outcome: ColumnType<string | null, string | null | undefined, string | null>;
  tokens: ColumnType<number, number | undefined, number>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface BlackboardDatabase {
  blackboard_space: BlackboardSpaceTable;
  blackboard_view: BlackboardViewTable;
  blackboard_view_version: BlackboardViewVersionTable;
  blackboard_view_grant: BlackboardViewGrantTable;
  blackboard_compose_turn: BlackboardComposeTurnTable;
}

export function jsonb(value: unknown) {
  return sql`${JSON.stringify(value)}::jsonb`;
}

export function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") return JSON.parse(value) as T;
  return value as T;
}

export function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export async function createBlackboardTables(db: Kysely<BlackboardDatabase>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS blackboard_space (
      owner_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL DEFAULT 1,
      home_view_id TEXT,
      view_order JSONB NOT NULL DEFAULT '[]',
      theme JSONB NOT NULL,
      composer JSONB NOT NULL,
      recent_mutation_ids JSONB NOT NULL DEFAULT '[]',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS blackboard_view (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      spec JSONB NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL CHECK (created_by IN ('owner', 'kernel')),
      forked_from TEXT,
      recent_mutation_ids JSONB NOT NULL DEFAULT '[]',
      deleted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_blackboard_view_owner_live
    ON blackboard_view (owner_id, updated_at DESC) WHERE deleted_at IS NULL
  `.execute(db);
  // One live copy of each built-in view (Chats, Settings) per owner.
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_blackboard_view_builtin_once
    ON blackboard_view (owner_id, forked_from) WHERE deleted_at IS NULL AND forked_from LIKE 'builtin:%'
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS blackboard_view_version (
      view_id TEXT NOT NULL REFERENCES blackboard_view(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      ops JSONB NOT NULL,
      inverse_ops JSONB NOT NULL,
      snapshot JSONB,
      summary TEXT NOT NULL,
      author TEXT NOT NULL CHECK (author IN ('owner', 'kernel')),
      turn_id TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (view_id, revision)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS blackboard_view_grant (
      owner_id TEXT NOT NULL,
      view_id TEXT NOT NULL REFERENCES blackboard_view(id) ON DELETE CASCADE,
      scope TEXT NOT NULL,
      granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_id, view_id, scope)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS blackboard_compose_turn (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      view_id TEXT,
      prompt TEXT NOT NULL,
      model TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running', 'waiting', 'done', 'failed', 'stopped')),
      plan JSONB,
      error_code TEXT,
      tokens INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_blackboard_compose_turn_status ON blackboard_compose_turn (status) WHERE status IN ('running', 'waiting')
  `.execute(db);
  // Compose history (what each turn did) and its owner/view lookup.
  await sql`ALTER TABLE blackboard_compose_turn ADD COLUMN IF NOT EXISTS outcome TEXT`.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_blackboard_compose_turn_owner_view ON blackboard_compose_turn (owner_id, view_id, created_at DESC)
  `.execute(db);
}
