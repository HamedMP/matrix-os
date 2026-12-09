import { migrateReports } from "./reports.js";
/**
 * Owner Postgres schema for swarm mission control (spec 2782 mission-control.md, block-model.md,
 * capacity-and-job-computers.md). Its own migration ledger (`mission_schema_migrations`) so it lands
 * beside WS-4's `agents_schema_migrations` without taking version numbers WS-4 layers will use.
 * Additive only. `agent_blocks` and `agent_refs` are the block-model tables; storage stays minimal
 * (content is jsonb in the shared block shape) while `agent_events` remains the source of truth.
 */
import { migrateConductor } from "./conductor.js";
import { sql, type ColumnType, type Kysely, type Transaction } from "kysely";
import type { AgentsDatabase } from "../database.js";

type Timestamp = ColumnType<Date, Date | string, Date | string>;
type Json = ColumnType<unknown, string, string>;

export interface MissionGoalsTable {
  create_plan: ColumnType<unknown, string | undefined, never>;
  id: string;
  owner_id: string;
  program_id: string;
  program_name: string;
  title: string;
  subtitle: string;
  spec_path: string | null;
  spec_state: string;
  spec_changed_at: Timestamp | null;
  computer_id: string;
  planned_layers: number;
  layers: Json;
  findings: Json;
  qa: Json;
  children: Json;
  pr_line: string | null;
  ci: string;
  last_activity: string;
  needs_you_count: number;
  agent_count: number;
  stall: Json;
  github_observed_at: Timestamp | null;
  revision: number;
  created_at: Timestamp;
  updated_at: Timestamp;
  archived_at: Timestamp | null;
}

export interface MissionRulesTable {
  id: string;
  owner_id: string;
  scope: string;
  /** The agent lineage id or the project root the rule is bound to. */
  scope_key: string;
  scope_label: string;
  origin_label: string;
  command_kind: string;
  match_prefix: Json;
  created_via: string;
  use_count: number;
  last_used_at: Timestamp | null;
  created_at: Timestamp;
  expires_at: Timestamp;
  revoked_at: Timestamp | null;
  revoke_reason: string | null;
  revision: number;
}

export interface MissionRuleEventsTable {
  id: string;
  owner_id: string;
  rule_id: string;
  kind: string;
  command_kind: string;
  at: Timestamp;
}

export interface MissionMovesTable {
  id: string;
  owner_id: string;
  client_request_id: string;
  node_id: string;
  new_node_id: string | null;
  from_target: Json;
  to_target: Json;
  initiator: string;
  agent_label: string;
  from_label: string;
  to_label: string;
  to_computer_name: string;
  summary_bytes: number | null;
  approvals_reset: number;
  state: string;
  error: string | null;
  revision: number;
  created_at: Timestamp;
  finished_at: Timestamp | null;
}

export interface MissionHeavyJobsTable {
  id: string;
  owner_id: string;
  computer_id: string;
  kind: string;
  label: string;
  detail: string;
  run_on_computer_id: string | null;
  run_on_computer_name: string | null;
  estimate: string | null;
  state: string;
  queued_at: Timestamp;
  started_at: Timestamp | null;
}

export interface AgentBlocksTable {
  id: string;
  owner_id: string;
  lineage_id: string;
  parent_block_id: string | null;
  kind: string;
  position: string;
  content: Json;
  revision: number;
  created_at: Timestamp;
  archived_at: Timestamp | null;
}

export interface AgentRefsTable {
  id: string;
  owner_id: string;
  from_lineage_id: string;
  from_block_id: string;
  to_lineage_id: string;
  to_block_id: string | null;
  kind: string;
  excerpt: string;
  created_at: Timestamp;
}

export interface MissionReclaimTable {
  id: string;
  owner_id: string;
  computer_id: string;
  computer_name: string;
  pressure: string;
  signal: string;
  items: Json;
  never_touched: Json;
  approved_item_ids: Json;
  state: string;
  revision: number;
  created_at: Timestamp;
}

export interface MissionJobQuotesTable {
  id: string;
  owner_id: string;
  goal_id: string;
  quote: Json;
  terms: ColumnType<unknown, string | null | undefined, string | null>;
  expires_at: Timestamp;
  created_at: Timestamp;
}

export interface MissionJobComputersTable {
  id: string;
  owner_id: string;
  goal_id: string;
  quote_id: string;
  allocation: ColumnType<unknown, string | undefined, string>;
  approved_terms: ColumnType<unknown, string | null | undefined, string | null>;
  shutdown_at: ColumnType<Date | null, Date | undefined, Date>;

  client_request_id: string;
  label: string;
  state: string;
  archive_expires_at: Timestamp | null;
  resume: Json;
  created_at: Timestamp;
}

export interface MissionDatabase extends AgentsDatabase {
  mission_schema_migrations: { version: number; name: string; applied_at: ColumnType<Date, never, never> };
  mission_goals: MissionGoalsTable;
  mission_agent_reports: { owner_id: string; request_id: string; seq: ColumnType<string, never, never>; agent_slug: string; report: Json; published: ColumnType<boolean, boolean | undefined, boolean> };
  mission_conductor: {
    owner_id: string; goal_id: string; plan_revision: number; epoch: number; paused: boolean;
    driver: ColumnType<unknown, string | null, string | null>; lease_until: Timestamp | null;
    deadline: Timestamp | null; token_cap: number; cost_cap: number; tokens_reserved: number; cost_reserved: number;
  };
  mission_pause_all: { owner_id: string; paused: boolean };
  mission_driver_actions: { owner_id: string; goal_id: string; event_id: string; kind: string; target: string; digest: string; created_at: Timestamp; finished_at: Timestamp | null };
  mission_rules: MissionRulesTable;
  mission_rule_events: MissionRuleEventsTable;
  mission_moves: MissionMovesTable;
  mission_heavy_jobs: MissionHeavyJobsTable;
  agent_blocks: AgentBlocksTable;
  agent_refs: AgentRefsTable;
  mission_reclaim: MissionReclaimTable;
  mission_job_quotes: MissionJobQuotesTable;
  mission_job_computers: MissionJobComputersTable;
}

async function createMissionTables(trx: Transaction<MissionDatabase>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS mission_goals (
      id TEXT NOT NULL, owner_id TEXT NOT NULL, program_id TEXT NOT NULL, program_name TEXT NOT NULL, title TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '', spec_path TEXT, spec_state TEXT NOT NULL DEFAULT 'missing', spec_changed_at TIMESTAMPTZ,
      computer_id TEXT NOT NULL, planned_layers INTEGER NOT NULL DEFAULT 0 CHECK (planned_layers BETWEEN 0 AND 20),
      layers JSONB NOT NULL DEFAULT '[]', findings JSONB NOT NULL DEFAULT '[]', qa JSONB NOT NULL DEFAULT '[]', children JSONB NOT NULL DEFAULT '[]',
      pr_line TEXT, ci TEXT NOT NULL DEFAULT 'unknown', last_activity TEXT NOT NULL DEFAULT '', needs_you_count INTEGER NOT NULL DEFAULT 0,
      agent_count INTEGER NOT NULL DEFAULT 0, stall JSONB NOT NULL DEFAULT 'null', github_observed_at TIMESTAMPTZ,
      revision INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      archived_at TIMESTAMPTZ, PRIMARY KEY (owner_id, id)
    )`.execute(trx);
  await sql`
    CREATE TABLE IF NOT EXISTS mission_rules (
      id TEXT NOT NULL, owner_id TEXT NOT NULL, scope TEXT NOT NULL CHECK (scope IN ('agent', 'project')), scope_key TEXT NOT NULL,
      scope_label TEXT NOT NULL, origin_label TEXT NOT NULL, command_kind TEXT NOT NULL, match_prefix JSONB NOT NULL DEFAULT '[]',
      created_via TEXT NOT NULL, use_count INTEGER NOT NULL DEFAULT 0, last_used_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ, revoke_reason TEXT, revision INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (owner_id, id)
    )`.execute(trx);
  await sql`CREATE INDEX IF NOT EXISTS mission_rules_active ON mission_rules (owner_id, scope, scope_key) WHERE revoked_at IS NULL`.execute(trx);
  await sql`
    CREATE TABLE IF NOT EXISTS mission_rule_events (
      id TEXT NOT NULL, owner_id TEXT NOT NULL, rule_id TEXT NOT NULL, kind TEXT NOT NULL, command_kind TEXT NOT NULL,
      at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (owner_id, id)
    )`.execute(trx);
  await sql`
    CREATE TABLE IF NOT EXISTS mission_moves (
      id TEXT NOT NULL, owner_id TEXT NOT NULL, client_request_id TEXT NOT NULL, node_id TEXT NOT NULL, new_node_id TEXT,
      from_target JSONB NOT NULL, to_target JSONB NOT NULL, initiator TEXT NOT NULL, agent_label TEXT NOT NULL, from_label TEXT NOT NULL,
      to_label TEXT NOT NULL, to_computer_name TEXT NOT NULL, summary_bytes INTEGER, approvals_reset INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL, error TEXT, revision INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), finished_at TIMESTAMPTZ,
      PRIMARY KEY (owner_id, id), UNIQUE (owner_id, client_request_id, node_id)
    )`.execute(trx);
  // One live move per agent (MC-4.5): a second Move while one runs is refused by the index, not a pre-read.
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS mission_moves_one_live ON mission_moves (owner_id, node_id) WHERE state NOT IN ('done', 'failed', 'cancelled')`.execute(trx);
  await sql`
    CREATE TABLE IF NOT EXISTS mission_heavy_jobs (
      id TEXT NOT NULL, owner_id TEXT NOT NULL, computer_id TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
      run_on_computer_id TEXT, run_on_computer_name TEXT, estimate TEXT, state TEXT NOT NULL, queued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      started_at TIMESTAMPTZ, PRIMARY KEY (owner_id, id)
    )`.execute(trx);
  await sql`CREATE INDEX IF NOT EXISTS mission_heavy_jobs_computer ON mission_heavy_jobs (owner_id, computer_id, state, queued_at)`.execute(trx);
  await sql`
    CREATE TABLE IF NOT EXISTS agent_blocks (
      id TEXT NOT NULL, owner_id TEXT NOT NULL, lineage_id TEXT NOT NULL, parent_block_id TEXT, kind TEXT NOT NULL, position TEXT NOT NULL,
      content JSONB NOT NULL, revision INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), archived_at TIMESTAMPTZ,
      PRIMARY KEY (owner_id, id)
    )`.execute(trx);
  await sql`CREATE INDEX IF NOT EXISTS agent_blocks_page ON agent_blocks (owner_id, lineage_id, position) WHERE archived_at IS NULL`.execute(trx);
  await sql`
    CREATE TABLE IF NOT EXISTS agent_refs (
      id TEXT NOT NULL, owner_id TEXT NOT NULL, from_lineage_id TEXT NOT NULL, from_block_id TEXT NOT NULL, to_lineage_id TEXT NOT NULL,
      to_block_id TEXT, kind TEXT NOT NULL CHECK (kind IN ('mention', 'embed')), excerpt TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (owner_id, id)
    )`.execute(trx);
  await sql`CREATE INDEX IF NOT EXISTS agent_refs_to ON agent_refs (owner_id, to_lineage_id, created_at DESC)`.execute(trx);
  await sql`
    CREATE TABLE IF NOT EXISTS mission_reclaim (
      id TEXT NOT NULL, owner_id TEXT NOT NULL, computer_id TEXT NOT NULL, computer_name TEXT NOT NULL, pressure TEXT NOT NULL, signal TEXT NOT NULL,
      items JSONB NOT NULL, never_touched JSONB NOT NULL DEFAULT '[]', approved_item_ids JSONB NOT NULL DEFAULT '[]', state TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (owner_id, id)
    )`.execute(trx);
  await sql`
    CREATE TABLE IF NOT EXISTS mission_job_quotes (
      id TEXT NOT NULL, owner_id TEXT NOT NULL, goal_id TEXT NOT NULL, quote JSONB NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (owner_id, id)
    )`.execute(trx);
  await sql`
    CREATE TABLE IF NOT EXISTS mission_job_computers (
      id TEXT NOT NULL, owner_id TEXT NOT NULL, goal_id TEXT NOT NULL, quote_id TEXT NOT NULL, client_request_id TEXT NOT NULL, label TEXT NOT NULL,
      state TEXT NOT NULL, archive_expires_at TIMESTAMPTZ, resume JSONB NOT NULL DEFAULT 'null', created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_id, id), UNIQUE (owner_id, client_request_id)
    )`.execute(trx);
}

export interface MissionMigration {
  version: number;
  name: string;
  up: (trx: Transaction<MissionDatabase>) => Promise<void>;
}

export const MISSION_MIGRATIONS: readonly MissionMigration[] = [{ version: 1, name: "mission_control", up: createMissionTables }, {
  version: 2, name: "job_computer_allocations",
  async up(trx) {
    await sql`ALTER TABLE mission_job_quotes ADD COLUMN terms JSONB`.execute(trx);
    await sql`ALTER TABLE mission_job_computers ADD COLUMN allocation JSONB, ADD COLUMN approved_terms JSONB, ADD COLUMN shutdown_at TIMESTAMPTZ`.execute(trx);
    await sql`CREATE INDEX mission_jobs_by_quote ON mission_job_computers(owner_id, quote_id)`.execute(trx);
  },
}, {
  version: 3, name: "board_goal_create_plan",
  async up(trx) {
    await sql`ALTER TABLE mission_goals ADD COLUMN create_plan JSONB`.execute(trx);
  },
}, { version: 4, name: "goal_conductor", up: migrateConductor }, { version: 5, name: "agent_reports", up: migrateReports }, {
  version: 6, name: "conductor_deadline",
  async up(trx) {
    await sql`ALTER TABLE mission_conductor ADD COLUMN deadline timestamptz`.execute(trx);
    // Previous approvals did not retain the approval time. Require fresh approval for their timed plans.
    await sql`UPDATE mission_conductor c SET paused=true, driver=NULL, lease_until=NULL, epoch=c.epoch+1
      FROM mission_goals g WHERE c.owner_id=g.owner_id AND c.goal_id=g.id AND g.create_plan->'stopAt'->>'maxHours' IS NOT NULL`.execute(trx);
  },
}];

/** Applies every missing version in ascending order inside one transaction, under an advisory lock. */
export async function bootstrapMissionDatabase(db: Kysely<MissionDatabase>, migrations: readonly MissionMigration[] = MISSION_MIGRATIONS): Promise<number[]> {
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('matrix_mission_schema'))`.execute(trx);
    await sql`
      CREATE TABLE IF NOT EXISTS mission_schema_migrations (
        version INTEGER PRIMARY KEY CHECK (version > 0), name TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`.execute(trx);
    const done = new Set((await trx.selectFrom("mission_schema_migrations").select("version").execute()).map((row) => row.version));
    const applied: number[] = [];
    for (const migration of [...migrations].sort((a, b) => a.version - b.version)) {
      if (done.has(migration.version)) continue;
      await migration.up(trx);
      await trx.insertInto("mission_schema_migrations").values({ version: migration.version, name: migration.name }).execute();
      applied.push(migration.version);
    }
    return applied;
  });
}
