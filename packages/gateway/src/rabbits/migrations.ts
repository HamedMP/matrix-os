import { sql, type Kysely, type Transaction } from "kysely";

/**
 * Rabbit tables use their own ledger, never `BOT_MIGRATIONS`: the bot runner
 * refuses a database with versions it does not know (`newer_schema`), so a
 * host-bundle rollback would break bots. This runner tolerates newer rabbit
 * versions and keeps running read-compatible.
 */
export interface RabbitMigration {
  version: number;
  name: string;
  up(trx: Transaction<unknown>): Promise<void>;
}

const LOCK = sql`SELECT pg_advisory_xact_lock(hashtextextended('matrix-rabbit-schema', 0))`;

export const RABBIT_MIGRATIONS: readonly RabbitMigration[] = [
  {
    version: 1,
    name: "rabbit_profiles",
    async up(trx) {
      await sql`
        CREATE TABLE rabbit_profiles (
          owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 160),
          rabbit_id TEXT NOT NULL CHECK (rabbit_id ~ '^bot_[a-z0-9]{8,64}$'),
          handle TEXT NOT NULL CHECK (handle ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
          is_matrix_rabbit BOOLEAN NOT NULL DEFAULT false,
          pronouns TEXT CHECK (pronouns IS NULL OR char_length(pronouns) <= 32),
          career TEXT NOT NULL CHECK (char_length(career) BETWEEN 1 AND 40),
          purpose TEXT CHECK (purpose IS NULL OR octet_length(purpose) <= 1024),
          aspirations JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(aspirations) = 'array' AND jsonb_array_length(aspirations) <= 8),
          trait_chips TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(trait_chips) <= 5),
          sliders JSONB CHECK (sliders IS NULL OR jsonb_typeof(sliders) = 'object'),
          look JSONB NOT NULL CHECK (jsonb_typeof(look) = 'object' AND octet_length(look::text) <= 512),
          voice_id TEXT CHECK (voice_id IS NULL OR char_length(voice_id) <= 128),
          home_computer_id TEXT CHECK (home_computer_id IS NULL OR char_length(home_computer_id) <= 128),
          autonomy TEXT NOT NULL DEFAULT 'ask_risky' CHECK (autonomy IN ('ask_all', 'ask_risky', 'act_report', 'full')),
          action_overrides JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(action_overrides) = 'object'),
          daily_budget_micro_usd BIGINT CHECK (daily_budget_micro_usd IS NULL OR daily_budget_micro_usd >= 0),
          paused_until TIMESTAMPTZ,
          scope TEXT NOT NULL DEFAULT 'personal' CHECK (scope IN ('personal', 'org')),
          template_ref JSONB,
          revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          archived_at TIMESTAMPTZ,
          PRIMARY KEY (owner_id, rabbit_id)
        )
      `.execute(trx);
      await sql`CREATE UNIQUE INDEX rabbit_profiles_live_handle ON rabbit_profiles(owner_id, handle) WHERE archived_at IS NULL`.execute(trx);
      await sql`CREATE UNIQUE INDEX rabbit_profiles_matrix_rabbit ON rabbit_profiles(owner_id) WHERE is_matrix_rabbit`.execute(trx);
      await sql`CREATE INDEX rabbit_profiles_gallery ON rabbit_profiles(owner_id, is_matrix_rabbit DESC, created_at, rabbit_id) WHERE archived_at IS NULL`.execute(trx);
    },
  },
  {
    version: 2,
    name: "bot_memory_pins",
    // Additive and nullable on a bot table: older bundles ignore the column, and the bot ledger is untouched.
    async up(trx) {
      await sql`ALTER TABLE bot_memory_items ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ`.execute(trx);
    },
  },
  {
    version: 3,
    name: "rabbit_hatch_drafts",
    async up(trx) {
      await sql`
        CREATE TABLE rabbit_hatch_drafts (
          owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 160),
          draft_id TEXT NOT NULL CHECK (draft_id ~ '^hdr_[a-z0-9]{16,40}$'),
          client_request_id TEXT NOT NULL CHECK (char_length(client_request_id) BETWEEN 1 AND 160),
          step TEXT NOT NULL CHECK (step IN ('purpose', 'personality', 'skills', 'environment', 'hatch')),
          source TEXT NOT NULL CHECK (source IN ('blank', 'template', 'chat', 'onboarding', 'discovery', 'import', 'growth')),
          payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 32768),
          revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
          hatched_rabbit_id TEXT CHECK (hatched_rabbit_id IS NULL OR hatched_rabbit_id ~ '^bot_[a-z0-9]{8,64}$'),
          hatch_request_id TEXT CHECK (hatch_request_id IS NULL OR char_length(hatch_request_id) BETWEEN 1 AND 160),
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          PRIMARY KEY (owner_id, draft_id),
          UNIQUE (owner_id, client_request_id)
        )
      `.execute(trx);
      await sql`CREATE INDEX rabbit_hatch_drafts_expiry ON rabbit_hatch_drafts(expires_at)`.execute(trx);
    },
  },
  {
    version: 4,
    name: "rabbit_skills",
    async up(trx) {
      await sql`ALTER TABLE rabbit_profiles ADD COLUMN IF NOT EXISTS skill_areas TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(skill_areas) <= 8)`.execute(trx);
      await sql`
        CREATE TABLE rabbit_skill_evidence (
          owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 160),
          evidence_id TEXT NOT NULL CHECK (evidence_id ~ '^ev_[a-z0-9]{16,40}$'),
          rabbit_id TEXT NOT NULL CHECK (rabbit_id ~ '^bot_[a-z0-9]{8,64}$'),
          area TEXT NOT NULL CHECK (char_length(area) BETWEEN 1 AND 40),
          kind TEXT NOT NULL CHECK (kind IN ('pr_merged_clean', 'review_accepted', 'review_reverted', 'tests_passed', 'docs_pr_approved', 'task_accepted', 'eval_score')),
          points INTEGER NOT NULL CHECK (points BETWEEN -10 AND 10),
          source_ref JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(source_ref) = 'object' AND octet_length(source_ref::text) <= 2048),
          caption TEXT CHECK (caption IS NULL OR char_length(caption) <= 160),
          dedupe_key TEXT NOT NULL CHECK (char_length(dedupe_key) BETWEEN 1 AND 200),
          observed_at TIMESTAMPTZ NOT NULL,
          PRIMARY KEY (owner_id, evidence_id),
          UNIQUE (owner_id, dedupe_key, area)
        )
      `.execute(trx);
      await sql`CREATE INDEX rabbit_skill_evidence_prune ON rabbit_skill_evidence(observed_at)`.execute(trx);
      await sql`
        CREATE TABLE rabbit_skill_levels (
          owner_id TEXT NOT NULL,
          rabbit_id TEXT NOT NULL,
          area TEXT NOT NULL CHECK (char_length(area) BETWEEN 1 AND 40),
          points INTEGER NOT NULL DEFAULT 0,
          level INTEGER NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 10),
          last_caption TEXT,
          updated_at TIMESTAMPTZ NOT NULL,
          PRIMARY KEY (owner_id, rabbit_id, area)
        )
      `.execute(trx);
    },
  },
  {
    version: 5,
    name: "rabbit_warrens",
    async up(trx) {
      await sql`
        CREATE TABLE rabbit_warrens (
          owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 160),
          warren_id TEXT NOT NULL CHECK (warren_id ~ '^wrn_[a-z0-9]{16,40}$'),
          client_request_id TEXT NOT NULL CHECK (char_length(client_request_id) BETWEEN 1 AND 160),
          name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
          revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          deleted_at TIMESTAMPTZ,
          PRIMARY KEY (owner_id, warren_id),
          UNIQUE (owner_id, client_request_id)
        )
      `.execute(trx);
      await sql`
        CREATE TABLE rabbit_warren_members (
          owner_id TEXT NOT NULL, warren_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('rabbit', 'person')),
          ref TEXT NOT NULL CHECK (char_length(ref) BETWEEN 1 AND 80),
          added_at TIMESTAMPTZ NOT NULL,
          PRIMARY KEY (owner_id, warren_id, kind, ref),
          FOREIGN KEY (owner_id, warren_id) REFERENCES rabbit_warrens(owner_id, warren_id) ON DELETE CASCADE
        )
      `.execute(trx);
      await sql`
        CREATE TABLE rabbit_warren_cards (
          owner_id TEXT NOT NULL, warren_id TEXT NOT NULL,
          card_id TEXT NOT NULL CHECK (card_id ~ '^wcd_[a-z0-9]{16,40}$'),
          title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
          col TEXT NOT NULL CHECK (col IN ('up_next', 'doing', 'waiting_on_people', 'done_today')),
          rank DOUBLE PRECISION NOT NULL,
          assignee_kind TEXT CHECK (assignee_kind IS NULL OR assignee_kind IN ('rabbit', 'person')),
          assignee_ref TEXT CHECK (assignee_ref IS NULL OR char_length(assignee_ref) BETWEEN 1 AND 80),
          revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
          created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL, done_at TIMESTAMPTZ,
          PRIMARY KEY (owner_id, warren_id, card_id),
          FOREIGN KEY (owner_id, warren_id) REFERENCES rabbit_warrens(owner_id, warren_id) ON DELETE CASCADE
        )
      `.execute(trx);
      await sql`
        CREATE TABLE rabbit_warren_memory (
          owner_id TEXT NOT NULL, warren_id TEXT NOT NULL,
          item_id TEXT NOT NULL CHECK (item_id ~ '^wmm_[a-z0-9]{16,40}$'),
          text TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
          created_at TIMESTAMPTZ NOT NULL,
          PRIMARY KEY (owner_id, warren_id, item_id),
          FOREIGN KEY (owner_id, warren_id) REFERENCES rabbit_warrens(owner_id, warren_id) ON DELETE CASCADE
        )
      `.execute(trx);
    },
  },
  {
    version: 6,
    name: "rabbit_relationships",
    async up(trx) {
      await sql`
        CREATE TABLE rabbit_relationships (
          owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 160),
          relationship_id TEXT NOT NULL CHECK (relationship_id ~ '^rel_[a-z0-9]{16,40}$'),
          from_kind TEXT NOT NULL CHECK (from_kind IN ('rabbit', 'person')),
          from_ref TEXT NOT NULL CHECK (char_length(from_ref) BETWEEN 1 AND 80),
          to_kind TEXT NOT NULL CHECK (to_kind IN ('rabbit', 'person')),
          to_ref TEXT NOT NULL CHECK (char_length(to_ref) BETWEEN 1 AND 80),
          kind TEXT NOT NULL CHECK (kind IN ('works_with', 'hands_off_to', 'reviews', 'reports_to')),
          created_at TIMESTAMPTZ NOT NULL,
          PRIMARY KEY (owner_id, relationship_id),
          UNIQUE (owner_id, from_kind, from_ref, to_kind, to_ref, kind)
        )
      `.execute(trx);
    },
  },
  {
    version: 7,
    name: "rabbit_instruction_sync",
    // Additive and nullable: older bundles ignore both columns.
    async up(trx) {
      // sha256 of each character block the system wrote, or is about to write, into the agent's instructions.
      // NULL until the first character edit decides what, if anything, the system wrote before.
      await sql`ALTER TABLE rabbit_profiles ADD COLUMN IF NOT EXISTS character_block_hashes TEXT[]
        CHECK (character_block_hashes IS NULL OR cardinality(character_block_hashes) <= 8)`.execute(trx);
      // The profile revision of the newest character edit the agent's instructions do not hold yet; NULL when in step.
      await sql`ALTER TABLE rabbit_profiles ADD COLUMN IF NOT EXISTS instructions_pending_revision BIGINT
        CHECK (instructions_pending_revision IS NULL OR instructions_pending_revision > 0)`.execute(trx);
      await sql`CREATE INDEX IF NOT EXISTS rabbit_profiles_instructions_pending ON rabbit_profiles(owner_id, rabbit_id)
        WHERE instructions_pending_revision IS NOT NULL`.execute(trx);
    },
  },
  {
    version: 8,
    name: "rabbit_hatch_draft_template",
    // Additive and nullable: older bundles ignore the column, and drafts from before it have no template.
    async up(trx) {
      // The server-owned template a draft started from, so a client can find its unfinished draft again.
      // No index: an owner's drafts are few (10 unfinished, hatched ones kept 30 days), read through the primary key's owner prefix.
      await sql`ALTER TABLE rabbit_hatch_drafts ADD COLUMN IF NOT EXISTS template_id TEXT
        CHECK (template_id IS NULL OR template_id ~ '^[a-z0-9][a-z0-9-]{1,47}$')`.execute(trx);
    },
  },
  {
    version: 9,
    name: "rabbit_work_fields",
    // Additive: older bundles ignore the columns; existing rabbits get no role, no work identity and a shared home.
    async up(trx) {
      await sql`
        ALTER TABLE rabbit_profiles
          ADD COLUMN IF NOT EXISTS role TEXT CHECK (char_length(role) BETWEEN 1 AND 60),
          ADD COLUMN IF NOT EXISTS work_identity JSONB CHECK (jsonb_typeof(work_identity) = 'object' AND octet_length(work_identity::text) <= 512),
          ADD COLUMN IF NOT EXISTS home_dedicated BOOLEAN NOT NULL DEFAULT false
      `.execute(trx);
    },
  },
  {
    version: 10,
    name: "rabbit_hatch_confirmation",
    // An older claim has no proof of confirmation and resumes with the safe defaults.
    async up(trx) {
      await sql`ALTER TABLE rabbit_hatch_drafts ADD COLUMN IF NOT EXISTS hatch_settings_confirmed BOOLEAN`.execute(trx);
    },
  },
  {
    version: 11,
    name: "bot_tool_checkpoint_task_steps",
    // The run detail reads one task's steps in creation order. An index on a bot table, like version 2: older bundles
    // ignore it and the bot ledger is untouched. The bot tables exist by now (rabbits start after bots).
    async up(trx) {
      await sql`CREATE INDEX IF NOT EXISTS idx_bot_tool_checkpoints_task_steps
        ON bot_tool_checkpoints(owner_id, task_id, created_at, checkpoint_id)`.execute(trx);
    },
  },
  {
    version: 12,
    name: "rabbit_organization_binding",
    async up(trx) {
      // Old org-scoped rows have no verified org binding and stay private until assigned by an org producer.
      await sql`ALTER TABLE rabbit_profiles ADD COLUMN organization_id TEXT CHECK (
        organization_id IS NULL OR (scope = 'org' AND NOT is_matrix_rabbit
          AND char_length(organization_id) <= 128 AND organization_id ~ '^org_[A-Za-z0-9_-]+$')
      )`.execute(trx);
      await sql`CREATE UNIQUE INDEX rabbit_profiles_org_rabbit
        ON rabbit_profiles(organization_id, rabbit_id) WHERE archived_at IS NULL AND organization_id IS NOT NULL`.execute(trx);
      await sql`CREATE INDEX rabbit_profiles_org_page
        ON rabbit_profiles(organization_id, created_at, rabbit_id) WHERE archived_at IS NULL AND organization_id IS NOT NULL`.execute(trx);
    },
  },
  {
    version: 13, name: "employee_mailbox",
    async up(trx) {
      await sql`ALTER TABLE rabbit_profiles
        ADD COLUMN mailbox JSONB CHECK (jsonb_typeof(mailbox) = 'object' AND octet_length(mailbox::text) < 2048),
        ADD COLUMN mailbox_revision INTEGER NOT NULL DEFAULT 0 CHECK (mailbox_revision >= 0)`.execute(trx);
      // All record producers invalidate in-flight consent when retiring or transferring an employee.
      await sql`CREATE FUNCTION invalidate_rabbit_mailbox() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF (OLD.owner_id, OLD.scope, OLD.organization_id, OLD.archived_at) IS DISTINCT FROM
             (NEW.owner_id, NEW.scope, NEW.organization_id, NEW.archived_at)
             OR (OLD.role IS NOT NULL AND NEW.role IS NULL)
             OR (OLD.work_identity IS DISTINCT FROM NEW.work_identity
                 AND COALESCE(NEW.work_identity->>'email', NEW.work_identity->>'slack', '') = '') THEN
            NEW.mailbox := NULL;
            NEW.mailbox_revision := OLD.mailbox_revision + 1;
          END IF;
          RETURN NEW;
        END $$`.execute(trx);
      await sql`CREATE TRIGGER invalidate_rabbit_mailbox BEFORE UPDATE ON rabbit_profiles FOR EACH ROW
        EXECUTE FUNCTION invalidate_rabbit_mailbox()`.execute(trx);
    },
  },
  {
    version: 14,
    name: "rabbit_work_hours",
    // Additive and nullable: older bundles ignore the column, and existing rabbits keep working at any time.
    async up(trx) {
      // { days, start, end, tz }, validated by RabbitWorkHoursSchema on write. The routine scheduler reads it in SQL,
      // so the check keeps every stored value the shape that read expects. IS TRUE: a missing key compares as NULL.
      await sql`ALTER TABLE rabbit_profiles ADD COLUMN IF NOT EXISTS work_hours JSONB CHECK (work_hours IS NULL OR (
        jsonb_typeof(work_hours) = 'object' AND octet_length(work_hours::text) <= 512
        AND jsonb_typeof(work_hours -> 'days') = 'array' AND jsonb_typeof(work_hours -> 'start') = 'string'
        AND jsonb_typeof(work_hours -> 'end') = 'string' AND jsonb_typeof(work_hours -> 'tz') = 'string') IS TRUE)`.execute(trx);
    },
  },
  {
    version: 15,
    name: "rabbit_need_snoozes",
    // A new table: older bundles never read it, so they keep showing every Needs you item.
    async up(trx) {
      // R.10 "Ask me later": the owner's Needs you list leaves the item out until `snoozed_until`. What the item
      // stands for (a pending approval, a blocked task) is not touched. A row is written only for an item that is
      // listed at that moment, and every write deletes the rows that have run out, so the table stays small.
      await sql`
        CREATE TABLE IF NOT EXISTS rabbit_need_snoozes (
          owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 160),
          rabbit_id TEXT NOT NULL CHECK (rabbit_id ~ '^bot_[a-z0-9]{8,64}$'),
          item_id TEXT NOT NULL CHECK (item_id ~ '^(in|task)_[A-Za-z0-9_-]{8,64}$'),
          snoozed_until TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL,
          PRIMARY KEY (owner_id, rabbit_id, item_id)
        )
      `.execute(trx);
      await sql`CREATE INDEX IF NOT EXISTS rabbit_need_snoozes_until ON rabbit_need_snoozes(snoozed_until)`.execute(trx);
    },
  },
];

export type RabbitSchemaMode = "current" | "read_compatible";

function assertOrdered(migrations: readonly RabbitMigration[]): void {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1 || !/^[a-z][a-z0-9_]{0,63}$/.test(migration.name)) throw new Error("invalid_rabbit_migrations");
  });
}

/**
 * Applies pending rabbit migrations, one transaction per version under an
 * advisory lock. A recorded version newer than this code is logged and
 * tolerated: the runner reports `read_compatible` instead of throwing.
 */
export async function runRabbitMigrations(
  db: Kysely<unknown>,
  migrations: readonly RabbitMigration[] = RABBIT_MIGRATIONS,
): Promise<{ applied: number[]; mode: RabbitSchemaMode }> {
  assertOrdered(migrations);
  await sql`
    CREATE TABLE IF NOT EXISTS rabbit_schema_migrations (
      version INTEGER PRIMARY KEY CHECK (version > 0),
      name TEXT NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{0,63}$'),
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  const applied: number[] = [];
  for (const migration of migrations) {
    const ran = await db.transaction().execute(async (trx) => {
      await LOCK.execute(trx);
      const existing = await sql<{ name: string }>`SELECT name FROM rabbit_schema_migrations WHERE version = ${migration.version}`.execute(trx);
      const row = existing.rows[0];
      if (row) {
        if (row.name !== migration.name) throw new Error("invalid_rabbit_migrations");
        return false;
      }
      await migration.up(trx);
      await sql`INSERT INTO rabbit_schema_migrations (version, name) VALUES (${migration.version}, ${migration.name})`.execute(trx);
      return true;
    });
    if (ran) applied.push(migration.version);
  }
  const newest = await sql<{ version: number | null }>`SELECT max(version) AS version FROM rabbit_schema_migrations`.execute(db);
  const recorded = Number(newest.rows[0]?.version ?? 0);
  if (recorded > migrations.length) {
    console.warn("[rabbits] database has newer rabbit schema; running read-compatible", { recorded, known: migrations.length });
    return { applied, mode: "read_compatible" };
  }
  return { applied, mode: "current" };
}
