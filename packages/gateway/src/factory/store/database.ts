/**
 * Owner Postgres schema for the software factory (spec 2730 "Data model").
 * Versioned migrations run once each, in order, inside a transaction holding
 * the `matrix-factory-schema` advisory lock, so concurrent gateways apply a
 * version exactly once. CHECK constraints mirror the contract's Zod bounds; JSONB
 * bounds are twice the compact JSON limit because `jsonb::text` adds spaces.
 * Never edit a released version; add a new one.
 */
import { sql, type Transaction } from "kysely";
import type { FactoryDatabase, FactoryDb } from "./schema.js";

export type { FactoryDatabase, FactoryDb, FactoryExecutor } from "./schema.js";

const ID = (column: string, prefix: string, nullable = false) =>
  `${column} TEXT ${nullable ? "" : "NOT NULL"} CHECK (${column} ~ '^${prefix}_[A-Za-z0-9_-]{6,64}$')`;
const SLUG = (column: string) => `${column} TEXT NOT NULL CHECK (${column} ~ '^[a-z0-9][a-z0-9-]{0,31}$')`;
const ACTIVE_RUN = "('queued', 'running', 'waiting_human', 'waiting_ci', 'paused')";
const ACTIVE_STAGE = "('dispatched', 'accepted', 'running', 'waiting_human')";
const USAGE = `
  input_tokens BIGINT NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens BIGINT NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_read_tokens BIGINT NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_tokens BIGINT NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  cost_usd NUMERIC(12, 4) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  cost_basis TEXT NOT NULL DEFAULT 'unknown' CHECK (cost_basis IN ('metered', 'estimated', 'api_equivalent', 'unknown'))`;

const versionTable = (table: string, idColumn: string, maxBytes: number) => `
  CREATE TABLE ${table} (
    ${SLUG(idColumn)},
    version INTEGER NOT NULL CHECK (version > 0),
    sha TEXT NOT NULL CHECK (sha ~ '^[a-f0-9]{64}$'),
    content TEXT NOT NULL CHECK (octet_length(content) BETWEEN 1 AND ${maxBytes}),
    message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 500),
    author TEXT NOT NULL CHECK (author ~ '^(user:[A-Za-z0-9_.:@-]{1,190}|chat:chat_[A-Za-z0-9_-]{1,128}|file)$'),
    parent_version INTEGER CHECK (parent_version > 0),
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (${idColumn}, version)
  )`;

async function migrateFactoryV1(trx: Transaction<FactoryDatabase>): Promise<void> {
  const statements = [
    versionTable("factory_definition_versions", "factory_id", 64 * 1024),
    versionTable("factory_role_versions", "role_id", 40 * 1024),
    `CREATE TABLE factory_employees (
      ${ID("id", "emp")} PRIMARY KEY,
      name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
      runtime_slot TEXT NOT NULL CHECK (runtime_slot ~ '^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$' AND char_length(runtime_slot) <= 32),
      local BOOLEAN NOT NULL DEFAULT false,
      access_source TEXT NOT NULL CHECK (access_source IN ('matrix_ai', 'own_login')),
      status TEXT NOT NULL CHECK (status IN ('provisioning', 'needs_login', 'ready', 'busy', 'unreachable', 'retired')),
      status_detail TEXT CHECK (char_length(status_detail) <= 300),
      last_seen_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL,
      retired_at TIMESTAMPTZ,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
      CHECK ((status = 'retired') = (retired_at IS NOT NULL))
    )`,
    `CREATE UNIQUE INDEX idx_factory_employees_slot ON factory_employees(runtime_slot) WHERE retired_at IS NULL`,
    `CREATE TABLE factory_employee_roles (
      ${ID("employee_id", "emp")} REFERENCES factory_employees(id) ON DELETE CASCADE,
      ${SLUG("role_id")},
      role_version INTEGER NOT NULL CHECK (role_version > 0),
      PRIMARY KEY (employee_id, role_id)
    )`,
    `CREATE TABLE factory_triggers_seen (
      source TEXT NOT NULL CHECK (source ~ '^[a-z][a-z0-9_]{0,31}$'),
      event_id TEXT NOT NULL CHECK (char_length(event_id) BETWEEN 1 AND 128),
      received_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (source, event_id)
    )`,
    `CREATE INDEX idx_factory_triggers_seen_age ON factory_triggers_seen(received_at)`,
    // One card per Linear issue, keyed by workspace and issue id, so an edited card title cannot unlink it.
    `CREATE TABLE factory_linear_issue_cards (
      linear_organization_id TEXT NOT NULL CHECK (char_length(linear_organization_id) BETWEEN 1 AND 128),
      linear_issue_id TEXT NOT NULL CHECK (char_length(linear_issue_id) BETWEEN 1 AND 128),
      task_id TEXT NOT NULL CHECK (task_id ~ '^task_[A-Za-z0-9_-]{1,128}$'),
      PRIMARY KEY (linear_organization_id, linear_issue_id)
    )`,
    `CREATE TABLE factory_runs (
      ${ID("id", "run")} PRIMARY KEY,
      task_id TEXT NOT NULL CHECK (task_id ~ '^task_[A-Za-z0-9_-]{1,128}$'),
      project_id TEXT NOT NULL CHECK (project_id ~ '^proj_[A-Za-z0-9_-]{1,128}$'),
      task_key TEXT CHECK (char_length(task_key) <= 24),
      title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
      ${SLUG("factory_id")},
      factory_version INTEGER NOT NULL CHECK (factory_version > 0),
      source TEXT NOT NULL CHECK (source IN ('board', 'linear', 'slack', 'control_tower')),
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting_human', 'waiting_ci', 'paused', 'done', 'failed', 'cancelled')),
      current_stage TEXT CHECK (current_stage ~ '^[a-z][a-z0-9-]{0,31}$'),
      current_stage_kind TEXT CHECK (current_stage_kind ~ '^[a-z][a-z_]{0,31}$'),
      failure_code TEXT CHECK (failure_code ~ '^[a-z][a-z0-9_]{0,63}$'),
      ${ID("pinned_employee_id", "emp", true)},
      card_revision INTEGER NOT NULL CHECK (card_revision > 0),
      branch TEXT CHECK (char_length(branch) BETWEEN 1 AND 200),
      pr_number INTEGER CHECK (pr_number > 0),
      pr_url TEXT CHECK (char_length(pr_url) <= 500 AND pr_url ~ '^https://'),
      pr_state TEXT CHECK (pr_state IN ('open', 'draft', 'merged', 'closed')),
      outcome TEXT CHECK (outcome IN ('merged_clean', 'merged_rework', 'closed_unmerged', 'closed_by_person', 'failed', 'cancelled')),
      ${USAGE},
      interventions INTEGER NOT NULL DEFAULT 0 CHECK (interventions >= 0),
      event_seq INTEGER NOT NULL DEFAULT 0 CHECK (event_seq BETWEEN 0 AND 5000),
      created_at TIMESTAMPTZ NOT NULL,
      started_at TIMESTAMPTZ,
      pr_opened_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ,
      merged_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)
    )`,
    `CREATE UNIQUE INDEX idx_factory_runs_active_task ON factory_runs(task_id) WHERE status IN ${ACTIVE_RUN}`,
    `CREATE INDEX idx_factory_runs_factory ON factory_runs(factory_id, created_at DESC, id DESC)`,
    `CREATE INDEX idx_factory_runs_finished ON factory_runs(finished_at) WHERE finished_at IS NOT NULL`,
    `CREATE TABLE factory_threads (
      ${ID("id", "thr")} PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('run', 'employee')),
      ${ID("run_id", "run", true)} REFERENCES factory_runs(id) ON DELETE CASCADE,
      ${ID("employee_id", "emp", true)} REFERENCES factory_employees(id) ON DELETE CASCADE,
      chat_id TEXT CHECK (chat_id ~ '^chat_[A-Za-z0-9_-]{1,128}$'),
      linear_organization_id TEXT CHECK (char_length(linear_organization_id) <= 128),
      linear_session_id TEXT CHECK (char_length(linear_session_id) <= 128),
      linear_issue_id TEXT CHECK (char_length(linear_issue_id) <= 128),
      slack_channel TEXT CHECK (slack_channel ~ '^[CG][A-Z0-9]{8,14}$'),
      slack_thread_ts TEXT CHECK (slack_thread_ts ~ '^[0-9]{9,11}\\.[0-9]{6}$'),
      next_seq INTEGER NOT NULL DEFAULT 0 CHECK (next_seq >= 0),
      created_at TIMESTAMPTZ NOT NULL,
      CHECK ((kind = 'run') = (run_id IS NOT NULL)),
      CHECK ((kind = 'employee') = (employee_id IS NOT NULL))
    )`,
    `CREATE UNIQUE INDEX idx_factory_threads_run ON factory_threads(run_id) WHERE kind = 'run'`,
    `CREATE UNIQUE INDEX idx_factory_threads_employee ON factory_threads(employee_id) WHERE kind = 'employee'`,
    `CREATE INDEX idx_factory_threads_slack ON factory_threads(slack_channel, slack_thread_ts) WHERE slack_thread_ts IS NOT NULL`,
    `CREATE INDEX idx_factory_threads_linear_session ON factory_threads(linear_session_id) WHERE linear_session_id IS NOT NULL`,
    `CREATE INDEX idx_factory_threads_linear_issue ON factory_threads(linear_issue_id) WHERE linear_issue_id IS NOT NULL`,
    `CREATE TABLE factory_stage_runs (
      ${ID("id", "stg")} PRIMARY KEY,
      ${ID("run_id", "run", true)} REFERENCES factory_runs(id) ON DELETE CASCADE,
      ${ID("thread_id", "thr", true)} REFERENCES factory_threads(id) ON DELETE CASCADE,
      stage_id TEXT NOT NULL CHECK (stage_id ~ '^[a-z][a-z0-9-]{0,31}$'),
      stage_kind TEXT CHECK (stage_kind IN ('implement', 'review', 'checks', 'ship', 'triage', 'spec', 'verify')),
      kind TEXT NOT NULL CHECK (kind IN ('stage', 'respond')),
      attempt INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 100),
      ${ID("employee_id", "emp", true)} REFERENCES factory_employees(id),
      role_id TEXT CHECK (role_id ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
      role_version INTEGER CHECK (role_version > 0),
      harness TEXT CHECK (harness IN ('claude', 'codex', 'opencode', 'pi')),
      model TEXT CHECK (char_length(model) <= 160),
      access_source TEXT CHECK (access_source IN ('matrix_ai', 'own_login')),
      status TEXT NOT NULL CHECK (status IN ('queued', 'dispatched', 'accepted', 'running', 'waiting_human', 'finished', 'failed', 'cancelled')),
      failure_code TEXT CHECK (failure_code ~ '^[a-z][a-z0-9_]{0,63}$'),
      result JSONB CHECK (result IS NULL OR octet_length(result::text) <= 65536),
      terminal_ref TEXT CHECK (char_length(terminal_ref) <= 300),
      ${USAGE},
      last_event_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_event_seq >= 0),
      created_at TIMESTAMPTZ NOT NULL,
      started_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ,
      CHECK (run_id IS NOT NULL OR kind = 'respond'),
      CHECK (kind = 'stage' OR thread_id IS NOT NULL)
    )`,
    `CREATE UNIQUE INDEX idx_factory_stage_runs_employee_active ON factory_stage_runs(employee_id) WHERE status IN ${ACTIVE_STAGE}`,
    `CREATE UNIQUE INDEX idx_factory_stage_runs_run_active ON factory_stage_runs(run_id) WHERE kind = 'stage' AND status IN ('queued', 'dispatched', 'accepted', 'running', 'waiting_human')`,
    `CREATE INDEX idx_factory_stage_runs_run ON factory_stage_runs(run_id, created_at)`,
    `CREATE TABLE factory_run_events (
      ${ID("run_id", "run")} REFERENCES factory_runs(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 5000),
      ${ID("stage_run_id", "stg", true)},
      type TEXT NOT NULL CHECK (type ~ '^[a-z][a-z0-9_.]{0,63}$'),
      at TIMESTAMPTZ NOT NULL,
      data JSONB NOT NULL CHECK (octet_length(data::text) <= 16384),
      PRIMARY KEY (run_id, seq)
    )`,
    `CREATE TABLE factory_questions (
      ${ID("id", "q")} PRIMARY KEY,
      ${ID("run_id", "run")} REFERENCES factory_runs(id) ON DELETE CASCADE,
      ${ID("stage_run_id", "stg", true)},
      kind TEXT NOT NULL CHECK (kind IN ('answer', 'approve')),
      prompt TEXT NOT NULL CHECK (octet_length(prompt) BETWEEN 1 AND 4096),
      options JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) <= 8),
      status TEXT NOT NULL CHECK (status IN ('open', 'answered', 'expired', 'cancelled')),
      answer TEXT CHECK (char_length(answer) <= 4096),
      answered_via TEXT CHECK (answered_via IN ('chat', 'control_tower', 'slack', 'linear', 'github')),
      answered_by TEXT CHECK (char_length(answered_by) <= 200),
      created_at TIMESTAMPTZ NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      answered_at TIMESTAMPTZ,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)
    )`,
    `CREATE INDEX idx_factory_questions_open ON factory_questions(run_id) WHERE status = 'open'`,
    `CREATE TABLE factory_thread_messages (
      ${ID("id", "msg")} PRIMARY KEY,
      ${ID("thread_id", "thr")} REFERENCES factory_threads(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL CHECK (seq > 0),
      author TEXT NOT NULL CHECK (author ~ '^((user|agent|system|factory|employee):[A-Za-z0-9_.:@-]{1,190}|external:(slack|linear|github):[A-Za-z0-9_.:@-]{1,160})$'),
      author_name TEXT CHECK (char_length(author_name) <= 120),
      member BOOLEAN NOT NULL,
      channel TEXT NOT NULL CHECK (channel IN ('chat', 'control_tower', 'slack', 'linear', 'github')),
      source_id TEXT NOT NULL CHECK (char_length(source_id) BETWEEN 1 AND 200),
      body TEXT NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 8192),
      command TEXT CHECK (command IN ('stop', 'pause', 'resume', 'retry', 'approve', 'status')),
      ${ID("question_id", "q", true)},
      agent_delivery TEXT CHECK (agent_delivery IN ('pending', 'typed', 'respond_queued', 'handled')),
      deliveries JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(deliveries) = 'object'),
      created_at TIMESTAMPTZ NOT NULL,
      UNIQUE (thread_id, seq),
      UNIQUE (channel, source_id)
    )`,
    `CREATE INDEX idx_factory_messages_pending ON factory_thread_messages(thread_id, seq) WHERE agent_delivery = 'pending'`,
    `CREATE INDEX idx_factory_messages_recent ON factory_thread_messages(thread_id, created_at)`,
    `CREATE TABLE factory_deliveries (
      ${ID("message_id", "msg")} REFERENCES factory_thread_messages(id) ON DELETE CASCADE,
      channel TEXT NOT NULL CHECK (channel IN ('chat', 'control_tower', 'slack', 'linear', 'github')),
      state TEXT NOT NULL CHECK (state IN ('pending', 'delivered', 'failed', 'uncertain', 'skipped')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 100),
      next_attempt_at TIMESTAMPTZ NOT NULL,
      external_id TEXT CHECK (char_length(external_id) <= 200),
      last_code TEXT CHECK (last_code ~ '^[a-z][a-z0-9_]{0,63}$'),
      updated_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (message_id, channel)
    )`,
    `CREATE INDEX idx_factory_deliveries_due ON factory_deliveries(channel, next_attempt_at) WHERE state = 'pending'`,
    // Runner (employee computer) tables.
    `CREATE TABLE factory_inbox (
      ${ID("stage_run_id", "stg")} PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('stage', 'respond')),
      message JSONB NOT NULL CHECK (octet_length(message::text) <= 131072),
      status TEXT NOT NULL CHECK (status IN ('received', 'running', 'finished', 'failed', 'cancelled')),
      terminal_ref TEXT CHECK (char_length(terminal_ref) <= 300),
      next_seq INTEGER NOT NULL DEFAULT 0 CHECK (next_seq >= 0),
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      finished_at TIMESTAMPTZ
    )`,
    `CREATE INDEX idx_factory_inbox_unfinished ON factory_inbox(created_at) WHERE status IN ('received', 'running')`,
    `CREATE TABLE factory_outbox (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      ${ID("stage_run_id", "stg")},
      seq INTEGER NOT NULL CHECK (seq > 0),
      event_kind TEXT NOT NULL CHECK (event_kind ~ '^[a-z][a-z0-9_.]{0,63}$'),
      terminal BOOLEAN NOT NULL,
      message JSONB NOT NULL CHECK (octet_length(message::text) <= 131072),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      next_attempt_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL,
      UNIQUE (stage_run_id, seq)
    )`,
    `CREATE INDEX idx_factory_outbox_due ON factory_outbox(next_attempt_at, id)`,
    `CREATE INDEX idx_factory_outbox_evict ON factory_outbox(id) WHERE event_kind = 'progress'`,
  ];
  for (const statement of statements) await sql.raw(statement).execute(trx);
}

/** Durable dispatch retries (30 s / 2 min / 10 min): when to resend a stage run the employee did not accept. */
async function migrateFactoryV2(trx: Transaction<FactoryDatabase>): Promise<void> {
  for (const statement of [
    `ALTER TABLE factory_stage_runs ADD COLUMN next_attempt_at TIMESTAMPTZ`,
    `ALTER TABLE factory_stage_runs ADD COLUMN dispatch_retries INTEGER NOT NULL DEFAULT 0 CHECK (dispatch_retries BETWEEN 0 AND 10)`,
    `CREATE INDEX idx_factory_stage_runs_retry ON factory_stage_runs(next_attempt_at) WHERE next_attempt_at IS NOT NULL`,
  ]) await sql.raw(statement).execute(trx);
}

/** The Slack mention that created a card still waiting for a run; its run thread adopts it later, also after a restart. */
async function migrateFactoryV3(trx: Transaction<FactoryDatabase>): Promise<void> {
  await sql.raw(`CREATE TABLE factory_slack_card_origins (
    task_id TEXT PRIMARY KEY CHECK (task_id ~ '^task_[A-Za-z0-9_-]{1,128}$'),
    slack_channel TEXT NOT NULL CHECK (slack_channel ~ '^[CG][A-Z0-9]{8,14}$'),
    slack_thread_ts TEXT NOT NULL CHECK (slack_thread_ts ~ '^[0-9]{9,11}\\.[0-9]{6}$'),
    created_at TIMESTAMPTZ NOT NULL
  )`).execute(trx);
}

/** Employee identity (title, bio, signature style, avatar) and manual GitHub/Linear person links. */
async function migrateFactoryV4(trx: Transaction<FactoryDatabase>): Promise<void> {
  for (const statement of [
    `ALTER TABLE factory_employees ADD COLUMN title TEXT CHECK (char_length(title) BETWEEN 1 AND 60)`,
    `ALTER TABLE factory_employees ADD COLUMN bio TEXT CHECK (char_length(bio) BETWEEN 1 AND 280)`,
    `ALTER TABLE factory_employees ADD COLUMN signature_style TEXT NOT NULL DEFAULT 'name_role' CHECK (signature_style IN ('name_role', 'name_title', 'name'))`,
    `ALTER TABLE factory_employees ADD COLUMN avatar_type TEXT CHECK (avatar_type IN ('png', 'jpeg', 'webp'))`,
    `ALTER TABLE factory_employees ADD COLUMN avatar_etag TEXT CHECK (avatar_etag ~ '^[a-f0-9]{32}$')`,
    `ALTER TABLE factory_employees ADD COLUMN avatar_public_url TEXT CHECK (char_length(avatar_public_url) <= 500 AND avatar_public_url ~ '^https://')`,
    `ALTER TABLE factory_employees ADD CONSTRAINT factory_employees_avatar_pair CHECK ((avatar_type IS NULL) = (avatar_etag IS NULL) AND (avatar_public_url IS NULL OR avatar_type IS NOT NULL))`,
    `CREATE TABLE factory_person_links (
      user_id TEXT PRIMARY KEY CHECK (user_id ~ '^user_[A-Za-z0-9_-]{1,123}$'),
      github_login TEXT CHECK (github_login ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,38}$'),
      github_permission TEXT CHECK (github_permission IN ('admin', 'maintain', 'write', 'triage', 'read', 'none')),
      github_writer BOOLEAN NOT NULL DEFAULT false,
      github_verified_at TIMESTAMPTZ,
      linear_organization_id TEXT CHECK (char_length(linear_organization_id) BETWEEN 1 AND 128),
      linear_user_id TEXT CHECK (linear_user_id ~ '^[A-Za-z0-9_-]{1,128}$'),
      linear_display_name TEXT CHECK (char_length(linear_display_name) <= 120),
      updated_by TEXT NOT NULL CHECK (char_length(updated_by) BETWEEN 1 AND 200),
      updated_at TIMESTAMPTZ NOT NULL,
      CHECK ((linear_user_id IS NULL) = (linear_organization_id IS NULL))
    )`,
    `CREATE UNIQUE INDEX idx_factory_person_links_github ON factory_person_links(lower(github_login)) WHERE github_login IS NOT NULL`,
    `CREATE UNIQUE INDEX idx_factory_person_links_linear ON factory_person_links(linear_organization_id, linear_user_id) WHERE linear_user_id IS NOT NULL`,
  ]) await sql.raw(statement).execute(trx);
}

export interface FactoryMigration {
  readonly version: number;
  readonly name: string;
  readonly up: (trx: Transaction<FactoryDatabase>) => Promise<void>;
}

/** Applied in order; never edit a released version, add a new one. */
export const FACTORY_MIGRATIONS: readonly FactoryMigration[] = [
  { version: 1, name: "factory_core", up: migrateFactoryV1 },
  { version: 2, name: "factory_dispatch_retries", up: migrateFactoryV2 },
  { version: 3, name: "factory_slack_card_origins", up: migrateFactoryV3 },
  { version: 4, name: "factory_identity_links", up: migrateFactoryV4 },
];

export class FactorySchemaError extends Error {
  constructor(readonly code: "newer_schema" | "unordered_migrations") {
    super(code);
    this.name = "FactorySchemaError";
  }
}

function lock(trx: Transaction<FactoryDatabase>) {
  return sql`SELECT pg_advisory_xact_lock(hashtextextended('matrix-factory-schema', 0))`.execute(trx);
}

/**
 * Bring the owner database up to the newest factory schema this gateway knows.
 * Call after the project task schema (the claim transaction reads `project_tasks`).
 */
export async function bootstrapFactoryDatabase(
  db: FactoryDb,
  migrations: readonly FactoryMigration[] = FACTORY_MIGRATIONS,
): Promise<{ applied: number[] }> {
  if (migrations.some((migration, index) => migration.version !== index + 1)) throw new FactorySchemaError("unordered_migrations");
  await db.transaction().execute(async (trx) => {
    await lock(trx);
    await sql`
      CREATE TABLE IF NOT EXISTS factory_schema_migrations (
        version INTEGER PRIMARY KEY CHECK (version > 0),
        name TEXT NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{0,63}$'),
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(trx);
  });
  const applied: number[] = [];
  for (const migration of migrations) {
    const ran = await db.transaction().execute(async (trx) => {
      await lock(trx);
      const newest = await trx.selectFrom("factory_schema_migrations").select(sql<number>`max(version)`.as("version")).executeTakeFirst();
      if (Number(newest?.version ?? 0) > migrations.length) throw new FactorySchemaError("newer_schema");
      const existing = await trx.selectFrom("factory_schema_migrations").select("version")
        .where("version", "=", migration.version).executeTakeFirst();
      if (existing) return false;
      await migration.up(trx);
      await trx.insertInto("factory_schema_migrations").values({ version: migration.version, name: migration.name }).execute();
      return true;
    });
    if (ran) applied.push(migration.version);
  }
  return { applied };
}
