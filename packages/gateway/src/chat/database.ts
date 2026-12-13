import { bootstrapProjectSetups, type ChatProjectSetupsTable } from "./project-setup-database.js";
import { bootstrapMasterChats } from "./master-chat-database.js";
import { bootstrapChatBranching, bootstrapChatRewoundColumn } from "./branching-database.js";
import { bootstrapMemory } from "../memory/database.js";
import { bootstrapChatDefaults } from "./chat-defaults-repository.js";
import { bootstrapCompanyDriveSharingIndexes } from "./drive-sharing-guard.js";
import { bootstrapBrowserApprovalMetadata } from "./browser-approval-database.js";
import { bootstrapChatDriveProjects } from "./drive-project-database.js";
import { bootstrapChatExecutionDefaults } from "./execution-defaults.js";
import { bootstrapChatImports, type ChatImportDatabase } from "./import-database.js";
export type { ChatImportJobsTable, ChatImportMessagesTable } from "./import-database.js";
import { bootstrapChatMetadata } from "./metadata-schema.js";
import { bootstrapChatAttribution } from "./attribution-repair.js";
import { sql, type ColumnType, type Generated, type Kysely } from "kysely";
import { bootstrapMessagePurpose, type ChatMessagePurpose } from "./message-purpose.js";

type Timestamp = ColumnType<Date | string, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | string | null, Date | string | null | undefined, Date | string | null>;
type JsonValue = ColumnType<unknown, unknown, unknown>;

/** Host-owned receipts. A released generation can be claimed only after a confirmed process exit. */
export interface ClaudeNativeRecoveryTable {
  chat_id: string;
  owner_id: string;
  session_id: string;
  source_run_id: string;
  source_fingerprint: string;
  deadline_at: Timestamp;
  jobs: JsonValue;
  generation: number;
  status: "active" | "released" | "invalid";
}

export interface ChatsTable {
  id: string;
  owner_type: "personal" | "organization";
  owner_id: string;
  create_request_id: string;
  project_id: string | null;
  title: string;
  title_version: Generated<number>;
  title_manual: Generated<boolean>;
  activity_at: Timestamp;
  lifecycle: "active" | "archived";
  archived_at: Timestamp | null;
  attention: "none" | "approval_required" | "input_required" | "failed";
  revision: ColumnType<number, number | undefined, number>;
  last_turn_revision: Generated<number | null>;
  message_count: ColumnType<number, number | undefined, number>;
  collaboration: JsonValue | null;
  slack_private_source: Generated<boolean>;
  user_state: JsonValue | null;
  shell_state: JsonValue | null;
  fork_provenance: JsonValue | null;
  last_message_preview: string | null;
  current_selection: JsonValue | null;
  bound_driver_kind: string | null;
  bound_instance_id: string | null;
  bound_at_turn_id: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ChatMembersTable {
  chat_id: string;
  principal_type: "user" | "organization";
  principal_id: string;
  role: "owner" | "editor" | "viewer";
  created_at: Timestamp;
}

export interface ChatUserStateTable {
  marked_unread: Generated<boolean>;
  read_state_version: Generated<number>;
  chat_id: string;
  principal_id: string;
  read_through_seq: ColumnType<number, number | undefined, number>;
  pinned: ColumnType<boolean, boolean | undefined, boolean>;
  muted: ColumnType<boolean, boolean | undefined, boolean>;
  attention_acknowledged_at: NullableTimestamp;
  last_opened_at: NullableTimestamp;
  updated_at: Timestamp;
}

export interface ChatMessagesTable {
  id: string;
  chat_id: string;
  seq: number;
  role: "user" | "assistant" | "tool" | "system";
  purpose: ChatMessagePurpose;
  state: "pending" | "committed" | "failed";
  turn_id: string | null;
  run_id: string | null;
  actor_id: string | null;
  parts: JsonValue;
  follow_up_suggestion: ColumnType<string | null, string | null | undefined, string | null>;
  byte_count: number;
  search_text: string;
  created_at: Timestamp;
  /** Assistant replies: the Run's latest activity sequence when the reply last changed. Added by `bootstrapChatRewoundColumn`. */
  run_activity_seq?: string | number | null;
}

export interface ChatSideThreadsTable {
  id: string;
  chat_id: string;
  owner_type: "personal" | "organization";
  owner_id: string;
  active_request_id: string | null;
  busy_until: NullableTimestamp;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ChatSideMessagesTable {
  thread_id: string;
  seq: number;
  role: "user" | "assistant";
  content: string;
  client_request_id: string;
  created_at: Timestamp;
  /** The anchor this message was asked under (null: the whole chat). Added by `bootstrapChatBranching`. */
  forked_from_seq?: string | number | null;
}

/** Encrypted assistant-prose values are never projected into normal Chat rows. */
export interface ChatCredentialsTable {
  id: string;
  chat_id: string;
  message_id: string;
  run_id: string;
  owner_id: string;
  safe_offset: number;
  placeholder_length: number;
  envelope: JsonValue;
  revealed: ColumnType<boolean, boolean | undefined, boolean>;
  created_at: Timestamp;
}

export interface ChatAttachmentsTable {
  id: string;
  chat_id: string;
  message_id: string;
  kind: "file" | "image" | "diff" | "structured_ref";
  label: string;
  mime_type: string | null;
  size_bytes: number | null;
  owner_reference: string | null;
  created_at: Timestamp;
}

export interface ChatTurnsTable {
  /** Server-only original-input provenance; never projected into public Turn JSON. */
  owner_http_input: Generated<boolean>;
  id: string;
  chat_id: string;
  client_request_id: string;
  base_message_seq: number;
  input_message_id: string;
  status: "accepted" | "running" | "completed" | "failed" | "aborted";
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ChatRunsTable {
  id: string;
  chat_id: string;
  turn_id: string;
  client_request_id: string;
  attempt: number;
  driver_kind: string;
  instance_id: string;
  selection: JsonValue;
  interaction_mode: string;
  permission_mode: string;
  execution_root: JsonValue | null;
  execution_root_fingerprint: string | null;
  status: "accepted" | "running" | "waiting_for_approval" | "waiting_for_input" | "completed" | "failed" | "aborted";
  outcome: "completed" | "failed" | "aborted" | null;
  started_at: NullableTimestamp;
  completed_at: NullableTimestamp;
  history_boundary_seq: number;
  context_snapshot: Generated<unknown>;
  request_hash: Generated<string | null>;
  follow_up_filtering: Generated<boolean>;
  capability_snapshot: JsonValue;
  /** Admission-time snapshots (5.5 mid-task switch): set once on insert, never updated. */
  account_ref: ColumnType<string | null, string | null | undefined, never>;
  project_id: ColumnType<string | null, string | null | undefined, never>;
  runtime_slot: ColumnType<string | null, string | null | undefined, never>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ChatQueuedTurnsTable {
  owner_http_input: Generated<boolean>;
  id: string;
  chat_id: string;
  client_request_id: string;
  actor_request_id: ColumnType<string | null, string | null | undefined, string | null>;
  requesting_actor_id: ColumnType<string | null, string | null | undefined, string | null>;
  collaboration_scope_id: ColumnType<string | null, string | null | undefined, string | null>;
  accepted_seq: ColumnType<number | null, number | null | undefined, number | null>;
  payload_hash: ColumnType<string | null, string | null | undefined, string | null>;
  accepted_auth_epoch: ColumnType<number | null, number | null | undefined, number | null>;
  accepted_execution_generation: ColumnType<number | null, number | null | undefined, number | null>;
  accepted_execution_eligibility: ColumnType<unknown | null, unknown | null | undefined, unknown | null>;
  accepted_provider_access_source_id: ColumnType<string | null, string | null | undefined, string | null>;
  accepted_provider_route_generation: ColumnType<string | null, string | null | undefined, string | null>;
  retry_of_queued_turn_id: ColumnType<string | null, string | null | undefined, string | null>;
  position: number;
  status: "queued" | "claimed" | "cancelled" | "interrupted" | "unauthorized" | "unavailable";
  parts: JsonValue;
  driver_kind: string;
  instance_id: string;
  selection: JsonValue;
  interaction_mode: string;
  permission_mode: string;
  execution_root: JsonValue | null;
  execution_root_fingerprint: string | null;
  context_snapshot: Generated<unknown>;
  request_hash: Generated<string | null>;
  capability_snapshot: JsonValue;
  claimed_turn_id: string | null;
  claimed_run_id: string | null;
  cancelled_at: NullableTimestamp;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ChatRunSteersTable {
  id: string;
  chat_id: string;
  run_id: string;
  turn_id: string;
  client_request_id: string;
  message_id: string;
  queued_turn_id: string | null;
  parts: JsonValue;
  status: "pending" | "accepted" | "failed";
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ChatRunEventsTable {
  id: string;
  chat_id: string;
  run_id: string;
  run_seq: Generated<number | null>;
  /** Position in the Run's write order, moved by every insert and rewrite. Added by `bootstrapChatBranching`. */
  write_seq?: string | number | null;
  event: JsonValue;
  slack_review_proposal: Generated<unknown>;
  occurred_at: Timestamp;
}

export interface ChatApprovalOutcomesTable {
  run_id: string;
  approval_id: string;
  chat_id: string;
  decision: "approve" | "approve_for_session" | "decline" | "cancel";
  activity_id: string;
  resolved_at: Timestamp;
}

export interface ChatTerminalBindingsTable {
  chat_id: string;
  session_id: string;
  session_created_at: string | null;
  run_id: string | null;
  bound_at: Timestamp;
}

export interface ChatRunAdapterStateTable {
  run_id: string;
  driver_kind: string;
  instance_id: string;
  schema_version: number;
  state: JsonValue;
  byte_count: number;
  updated_at: Timestamp;
}

export interface ChatOutboxTable {
  cursor: Generated<number>;
  owner_type: "personal" | "organization";
  owner_id: string;
  chat_id: string;
  revision: number;
  event_type: string;
  revision_run_id: Generated<string | null>;
  payload: JsonValue;
  created_at: Timestamp;
}

export interface ChatDeletionsTable {
  owner_type: "personal" | "organization";
  owner_id: string;
  chat_id: string;
  request_id: string;
  deleted_at: Timestamp;
}

export interface ChatLegacyImportsTable {
  owner_type: "personal" | "organization";
  owner_id: string;
  source_kind: string;
  source_id: string;
  chat_id: string;
  source_hash: string;
  import_version: number;
  verification_status: "pending" | "verified" | "failed";
  updated_at: Timestamp;
}

export interface ChatMigrationsTable {
  owner_type: "personal" | "organization";
  owner_id: string;
  migration_id: string;
  phase: string;
  source_fingerprint: string;
  imported_count: number;
  error_count: number;
  cutover_at: NullableTimestamp;
  legacy_alias_expires_at: NullableTimestamp;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ChatDatabase extends ChatImportDatabase {
  chat_shares: {
    id: string;
    chat_id: string;
    token_hash: string;
    snapshot: JsonValue;
    created_at: Timestamp;
    expires_at: Timestamp;
  };
  chats: ChatsTable;
  chat_project_setups: ChatProjectSetupsTable;
  chat_members: ChatMembersTable;
  chat_user_state: ChatUserStateTable;
  chat_messages: ChatMessagesTable;
  chat_side_threads: ChatSideThreadsTable;
  chat_side_messages: ChatSideMessagesTable;
  chat_credentials: ChatCredentialsTable;
  chat_attachments: ChatAttachmentsTable;
  chat_turns: ChatTurnsTable;
  chat_runs: ChatRunsTable;
  chat_queued_turns: ChatQueuedTurnsTable;
  chat_run_steers: ChatRunSteersTable;
  chat_run_events: ChatRunEventsTable;
  chat_approval_outcomes: ChatApprovalOutcomesTable;
  chat_terminal_bindings: ChatTerminalBindingsTable;
  chat_run_adapter_state: ChatRunAdapterStateTable;
  chat_claude_native_recovery: ClaudeNativeRecoveryTable;
  chat_outbox: ChatOutboxTable;
  chat_deletions: ChatDeletionsTable;
  chat_legacy_imports: ChatLegacyImportsTable;
  chat_migrations: ChatMigrationsTable;
}

export async function bootstrapChatDatabase<Database extends ChatDatabase>(
  db: Kysely<Database>,
): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY,
      owner_type TEXT NOT NULL CHECK (owner_type IN ('personal', 'organization')),
      owner_id TEXT NOT NULL,
      create_request_id TEXT NOT NULL,
      project_id TEXT,
      title TEXT NOT NULL,
      lifecycle TEXT NOT NULL CHECK (lifecycle IN ('active', 'archived')),
      archived_at TIMESTAMPTZ,
      attention TEXT NOT NULL CHECK (attention IN ('none', 'approval_required', 'input_required', 'failed')),
      revision BIGINT NOT NULL DEFAULT 0,
      message_count BIGINT NOT NULL DEFAULT 0,
      collaboration JSONB,
      slack_private_source BOOLEAN NOT NULL DEFAULT FALSE,
      user_state JSONB,
      shell_state JSONB,
      fork_provenance JSONB,
      last_message_preview TEXT,
      current_selection JSONB,
      bound_driver_kind TEXT,
      bound_instance_id TEXT,
      bound_at_turn_id TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (owner_type, owner_id, create_request_id)
    )
  `.execute(db);
  await sql`ALTER TABLE chats ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`.execute(db);
  await sql`ALTER TABLE chats ADD COLUMN IF NOT EXISTS last_turn_revision BIGINT`.execute(db);
  await sql`ALTER TABLE chats ADD COLUMN IF NOT EXISTS slack_private_source BOOLEAN NOT NULL DEFAULT FALSE`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_side_threads (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL UNIQUE REFERENCES chats(id) ON DELETE CASCADE,
      owner_type TEXT NOT NULL CHECK (owner_type IN ('personal', 'organization')),
      owner_id TEXT NOT NULL,
      active_request_id TEXT,
      busy_until TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_side_messages (
      thread_id TEXT NOT NULL REFERENCES chat_side_threads(id) ON DELETE CASCADE,
      seq BIGINT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      client_request_id TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (thread_id, seq),
      UNIQUE (thread_id, client_request_id, role)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_chat_side_messages_page ON chat_side_messages(thread_id, seq)`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_members (
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      principal_type TEXT NOT NULL CHECK (principal_type IN ('user', 'organization')),
      principal_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (chat_id, principal_type, principal_id)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_user_state (
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      principal_id TEXT NOT NULL,
      read_through_seq BIGINT NOT NULL DEFAULT 0,
      pinned BOOLEAN NOT NULL DEFAULT false,
      muted BOOLEAN NOT NULL DEFAULT false,
      attention_acknowledged_at TIMESTAMPTZ,
      last_opened_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (chat_id, principal_id)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      seq BIGINT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool', 'system')),
      state TEXT NOT NULL CHECK (state IN ('pending', 'committed', 'failed')),
      turn_id TEXT,
      run_id TEXT,
      actor_id TEXT,
      purpose TEXT NOT NULL DEFAULT 'system' CHECK (purpose IN ('discussion', 'ai_request', 'assistant', 'system')),
      parts JSONB NOT NULL,
      byte_count INTEGER NOT NULL CHECK (byte_count >= 0 AND byte_count <= 131072),
      search_text TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL,
      UNIQUE (chat_id, seq)
    )
  `.execute(db);
  // Existing owner databases predate immutable collaboration attribution.
  // Keep this migration on the canonical Chat bootstrap path so no Chat write
  // can run before the columns exist.
  await sql`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS actor_id TEXT`.execute(db);
  await bootstrapMessagePurpose(db);
  await bootstrapChatRewoundColumn(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_attachments (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('file', 'image', 'diff', 'structured_ref')),
      label TEXT NOT NULL,
      mime_type TEXT,
      size_bytes INTEGER,
      owner_reference TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_turns (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      client_request_id TEXT NOT NULL,
      base_message_seq BIGINT NOT NULL,
      input_message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('accepted', 'running', 'completed', 'failed', 'aborted')),
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      UNIQUE (chat_id, client_request_id)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_runs (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      turn_id TEXT NOT NULL REFERENCES chat_turns(id) ON DELETE CASCADE,
      client_request_id TEXT NOT NULL,
      attempt INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 100),
      driver_kind TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      selection JSONB NOT NULL,
      interaction_mode TEXT NOT NULL,
      permission_mode TEXT NOT NULL,
      execution_root JSONB,
      execution_root_fingerprint TEXT,
      status TEXT NOT NULL CHECK (status IN ('accepted', 'running', 'waiting_for_approval', 'waiting_for_input', 'completed', 'failed', 'aborted')),
      outcome TEXT CHECK (outcome IN ('completed', 'failed', 'aborted')),
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ,
      history_boundary_seq BIGINT NOT NULL,
      capability_snapshot JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      UNIQUE (turn_id, attempt)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_credentials (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL,
      safe_offset INTEGER NOT NULL CHECK (safe_offset >= 0 AND safe_offset <= 131072),
      placeholder_length INTEGER NOT NULL CHECK (placeholder_length BETWEEN 1 AND 64),
      envelope JSONB NOT NULL,
      revealed BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (message_id, safe_offset)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_chat_credentials_chat_message ON chat_credentials(chat_id, message_id)`.execute(db);
  await sql`ALTER TABLE chat_runs ADD COLUMN IF NOT EXISTS context_snapshot JSONB`.execute(db);
  await sql`ALTER TABLE chat_runs ADD COLUMN IF NOT EXISTS request_hash TEXT`.execute(db);
  await sql`ALTER TABLE chat_runs ADD COLUMN IF NOT EXISTS follow_up_filtering BOOLEAN NOT NULL DEFAULT false`.execute(db);
  await sql`ALTER TABLE chat_runs ADD COLUMN IF NOT EXISTS account_ref TEXT, ADD COLUMN IF NOT EXISTS project_id TEXT,
    ADD COLUMN IF NOT EXISTS runtime_slot TEXT`.execute(db);
  await sql`
    ALTER TABLE chat_runs
    ADD COLUMN IF NOT EXISTS execution_root_fingerprint TEXT
  `.execute(db);
  await sql`
    ALTER TABLE chat_runs
    ADD COLUMN IF NOT EXISTS client_request_id TEXT
  `.execute(db);
  await sql`
    UPDATE chat_runs AS runs
    SET client_request_id = 'req_migrated_' || md5(runs.id)
    FROM chat_turns AS turns
    WHERE runs.turn_id = turns.id AND runs.client_request_id IS NULL
  `.execute(db);
  await sql`
    ALTER TABLE chat_runs
    ALTER COLUMN client_request_id SET NOT NULL
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_runs_retry_request
    ON chat_runs(turn_id, client_request_id)
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_runs_one_active
    ON chat_runs(chat_id)
    WHERE status IN ('accepted', 'running', 'waiting_for_approval', 'waiting_for_input')
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_queued_turns (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      client_request_id TEXT NOT NULL,
      actor_request_id TEXT,
      requesting_actor_id TEXT,
      collaboration_scope_id UUID,
      accepted_seq BIGINT,
      payload_hash TEXT,
      accepted_auth_epoch BIGINT,
      accepted_execution_generation BIGINT,
      accepted_execution_eligibility JSONB,
      accepted_provider_access_source_id TEXT,
      accepted_provider_route_generation TEXT,
      retry_of_queued_turn_id TEXT REFERENCES chat_queued_turns(id) ON DELETE SET NULL,
      position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 32),
      status TEXT NOT NULL CHECK (status IN ('queued', 'claimed', 'cancelled', 'interrupted', 'unauthorized', 'unavailable')),
      parts JSONB NOT NULL,
      driver_kind TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      selection JSONB NOT NULL,
      interaction_mode TEXT NOT NULL,
      permission_mode TEXT NOT NULL,
      execution_root JSONB,
      execution_root_fingerprint TEXT,
      capability_snapshot JSONB NOT NULL,
      claimed_turn_id TEXT REFERENCES chat_turns(id) ON DELETE SET NULL,
      claimed_run_id TEXT REFERENCES chat_runs(id) ON DELETE SET NULL,
      cancelled_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      UNIQUE (chat_id, client_request_id)
    )
  `.execute(db);
  await sql`ALTER TABLE chat_turns ADD COLUMN IF NOT EXISTS owner_http_input BOOLEAN NOT NULL DEFAULT false`.execute(db);
  await sql`ALTER TABLE chat_queued_turns ADD COLUMN IF NOT EXISTS owner_http_input BOOLEAN NOT NULL DEFAULT false`.execute(db);
  await sql`ALTER TABLE chat_queued_turns ADD COLUMN IF NOT EXISTS context_snapshot JSONB`.execute(db);
  await sql`ALTER TABLE chat_queued_turns ADD COLUMN IF NOT EXISTS request_hash TEXT`.execute(db);
  await sql`ALTER TABLE chat_queued_turns ADD COLUMN IF NOT EXISTS actor_request_id TEXT`.execute(db);
  await sql`ALTER TABLE chat_queued_turns ADD COLUMN IF NOT EXISTS requesting_actor_id TEXT`.execute(db);
  await sql`ALTER TABLE chat_queued_turns ADD COLUMN IF NOT EXISTS collaboration_scope_id UUID`.execute(db);
  await sql`ALTER TABLE chat_queued_turns ADD COLUMN IF NOT EXISTS accepted_seq BIGINT`.execute(db);
  await sql`ALTER TABLE chat_queued_turns ADD COLUMN IF NOT EXISTS payload_hash TEXT`.execute(db);
  await sql`ALTER TABLE chat_queued_turns ADD COLUMN IF NOT EXISTS accepted_auth_epoch BIGINT`.execute(db);
  await sql`ALTER TABLE chat_queued_turns ADD COLUMN IF NOT EXISTS accepted_execution_generation BIGINT`.execute(db);
  await sql`ALTER TABLE chat_queued_turns ADD COLUMN IF NOT EXISTS accepted_execution_eligibility JSONB`.execute(db);
  await sql`ALTER TABLE chat_queued_turns ADD COLUMN IF NOT EXISTS accepted_provider_access_source_id TEXT`.execute(db);
  await sql`ALTER TABLE chat_queued_turns ADD COLUMN IF NOT EXISTS accepted_provider_route_generation TEXT`.execute(db);
  await sql`
    ALTER TABLE chat_queued_turns
    ADD COLUMN IF NOT EXISTS retry_of_queued_turn_id TEXT REFERENCES chat_queued_turns(id) ON DELETE SET NULL
  `.execute(db);
  await sql`ALTER TABLE chat_queued_turns DROP CONSTRAINT IF EXISTS chat_queued_turns_position_check`.execute(db);
  await sql`
    ALTER TABLE chat_queued_turns ADD CONSTRAINT chat_queued_turns_position_check
    CHECK (position BETWEEN 1 AND 32)
  `.execute(db);
  await sql`ALTER TABLE chat_queued_turns DROP CONSTRAINT IF EXISTS chat_queued_turns_status_check`.execute(db);
  await sql`
    ALTER TABLE chat_queued_turns ADD CONSTRAINT chat_queued_turns_status_check
    CHECK (status IN ('queued', 'claimed', 'cancelled', 'interrupted', 'unauthorized', 'unavailable'))
  `.execute(db);
  await sql`
    ALTER TABLE chat_queued_turns
    DROP CONSTRAINT IF EXISTS chat_queued_turns_chat_id_client_request_id_key
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_queued_turns_personal_request
    ON chat_queued_turns(chat_id, client_request_id)
    WHERE requesting_actor_id IS NULL
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_queued_turns_shared_request
    ON chat_queued_turns(chat_id, requesting_actor_id, actor_request_id)
    WHERE requesting_actor_id IS NOT NULL
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_queued_turns_shared_sequence
    ON chat_queued_turns(chat_id, accepted_seq)
    WHERE collaboration_scope_id IS NOT NULL
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_queued_turns_position
    ON chat_queued_turns(chat_id, position)
    WHERE status = 'queued'
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_chat_queued_turns_claim
    ON chat_queued_turns(chat_id, status, position)
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_run_steers (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
      turn_id TEXT NOT NULL REFERENCES chat_turns(id) ON DELETE CASCADE,
      client_request_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      queued_turn_id TEXT REFERENCES chat_queued_turns(id) ON DELETE SET NULL,
      parts JSONB NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'failed')),
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      UNIQUE (chat_id, client_request_id)
    )
  `.execute(db);
  await sql`
    ALTER TABLE chat_run_steers
    ADD COLUMN IF NOT EXISTS queued_turn_id TEXT REFERENCES chat_queued_turns(id) ON DELETE SET NULL
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_chat_run_steers_run
    ON chat_run_steers(run_id, status, created_at)
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_run_events (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
      run_seq BIGINT,
      event JSONB NOT NULL,
      occurred_at TIMESTAMPTZ NOT NULL
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_approval_outcomes (
      run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
      approval_id TEXT NOT NULL,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      decision TEXT NOT NULL CHECK (decision IN ('approve', 'approve_for_session', 'decline', 'cancel')),
      activity_id TEXT NOT NULL,
      resolved_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (run_id, approval_id)
    )
  `.execute(db);
  await sql`
    INSERT INTO chat_approval_outcomes (
      run_id, approval_id, chat_id, decision, activity_id, resolved_at
    )
    SELECT run_id, approval_id, MIN(chat_id), MIN(decision), MIN(activity_id), MAX(resolved_at)
    FROM (
      SELECT run_id, event ->> 'approvalId' AS approval_id, chat_id,
        event ->> 'decision' AS decision, id AS activity_id, occurred_at AS resolved_at
      FROM chat_run_events
      WHERE event ->> 'type' = 'approval.resolved'
        AND event ->> 'approvalId' IS NOT NULL
        AND event ->> 'decision' IN ('approve', 'approve_for_session', 'decline', 'cancel')
    ) AS resolved
    GROUP BY run_id, approval_id
    HAVING COUNT(DISTINCT chat_id) = 1 AND COUNT(DISTINCT decision) = 1
    ON CONFLICT (run_id, approval_id) DO NOTHING
  `.execute(db);
  await sql`
    ALTER TABLE chat_run_events
    ADD COLUMN IF NOT EXISTS run_seq BIGINT,
    ADD COLUMN IF NOT EXISTS slack_review_proposal JSONB
  `.execute(db);
  await sql`
    WITH existing_max AS (
      SELECT run_id, COALESCE(MAX(run_seq), 0) AS max_sequence
      FROM chat_run_events
      GROUP BY run_id
    ), missing AS (
      SELECT events.id,
        COALESCE(existing_max.max_sequence, 0)
          + ROW_NUMBER() OVER (
            PARTITION BY events.run_id
            ORDER BY events.occurred_at, events.id
          ) AS sequence
      FROM chat_run_events AS events
      LEFT JOIN existing_max ON existing_max.run_id = events.run_id
      WHERE events.run_seq IS NULL
    )
    UPDATE chat_run_events AS events
    SET run_seq = missing.sequence
    FROM missing
    WHERE events.id = missing.id
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_terminal_bindings (
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      session_created_at TEXT,
      run_id TEXT REFERENCES chat_runs(id) ON DELETE SET NULL,
      bound_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (chat_id, session_id)
    )
  `.execute(db);
  await sql`
    ALTER TABLE chat_terminal_bindings
    ADD COLUMN IF NOT EXISTS session_created_at TEXT
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_chat_terminal_bindings_session
    ON chat_terminal_bindings(session_id)
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_run_adapter_state (
      run_id TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE,
      driver_kind TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      schema_version INTEGER NOT NULL CHECK (schema_version > 0),
      state JSONB NOT NULL,
      byte_count INTEGER NOT NULL CHECK (byte_count >= 0 AND byte_count <= 65536),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_claude_native_recovery (
      chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 160),
      session_id UUID NOT NULL,
      source_run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
      source_fingerprint TEXT NOT NULL CHECK (source_fingerprint ~ '^[0-9a-f]{64}$'),
      deadline_at TIMESTAMPTZ NOT NULL,
      jobs JSONB NOT NULL CHECK (jsonb_typeof(jobs) = 'array' AND jsonb_array_length(jobs) <= 50
        AND octet_length(jobs::text) <= 32768),
      generation INTEGER NOT NULL CHECK (generation > 0),
      status TEXT NOT NULL CHECK (status IN ('active', 'released', 'invalid')),
      CHECK ((status = 'invalid') = (jsonb_array_length(jobs) = 0))
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_chat_claude_native_recovery_released
    ON chat_claude_native_recovery(owner_id, deadline_at, chat_id) WHERE status = 'released'
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_outbox (
      cursor BIGSERIAL PRIMARY KEY,
      owner_type TEXT NOT NULL CHECK (owner_type IN ('personal', 'organization')),
      owner_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      revision BIGINT NOT NULL,
      event_type TEXT NOT NULL,
      payload JSONB NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`ALTER TABLE chat_outbox ADD COLUMN IF NOT EXISTS revision_run_id TEXT`.execute(db);
  // Pre-release previews wrote draft parts into messages and captured outbox
  // content. Remove those optional drafts once, keeping the reply and cursor.
  // The column and cleanup commit together so a failed upgrade can retry.
  await sql`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'chat_messages'::regclass AND attname = 'follow_up_suggestion' AND NOT attisdropped
      ) THEN
        ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS follow_up_suggestion TEXT
          CHECK (char_length(follow_up_suggestion) BETWEEN 1 AND 360);
        UPDATE chat_messages
        SET parts = jsonb_path_query_array(parts, '$[*] ? (@.type != "follow_up_suggestion")')
        WHERE parts @> '[{"type":"follow_up_suggestion"}]'::jsonb;
        UPDATE chat_outbox
        SET payload = payload - 'streamContent'
        WHERE payload @? '$.streamContent.messages[*].parts[*] ? (@.type == "follow_up_suggestion")';
      END IF;
    END $$;
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_deletions (
      owner_type TEXT NOT NULL CHECK (owner_type IN ('personal', 'organization')),
      owner_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      deleted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_type, owner_id, chat_id),
      UNIQUE (owner_type, owner_id, request_id)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_legacy_imports (
      owner_type TEXT NOT NULL CHECK (owner_type IN ('personal', 'organization')),
      owner_id TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      source_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      source_hash TEXT NOT NULL,
      import_version INTEGER NOT NULL CHECK (import_version > 0),
      verification_status TEXT NOT NULL CHECK (verification_status IN ('pending', 'verified', 'failed')),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_type, owner_id, source_kind, source_id)
    )
  `.execute(db);
  await bootstrapChatImports(db);
  await sql`
    CREATE TABLE IF NOT EXISTS chat_migrations (
      owner_type TEXT NOT NULL CHECK (owner_type IN ('personal', 'organization')),
      owner_id TEXT NOT NULL,
      migration_id TEXT NOT NULL,
      phase TEXT NOT NULL,
      source_fingerprint TEXT NOT NULL,
      imported_count INTEGER NOT NULL DEFAULT 0,
      error_count INTEGER NOT NULL DEFAULT 0,
      cutover_at TIMESTAMPTZ,
      legacy_alias_expires_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_type, owner_id, migration_id)
    )
  `.execute(db);

  await bootstrapChatMetadata(db);
  await bootstrapProjectSetups(db);
  await bootstrapChatAttribution(db);

  await sql`CREATE INDEX IF NOT EXISTS idx_chats_owner_updated ON chats(owner_type, owner_id, lifecycle, updated_at DESC, id)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_chats_owner_archived ON chats(owner_type, owner_id, archived_at DESC, id) WHERE lifecycle = 'archived'`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_chats_owner_project ON chats(owner_type, owner_id, project_id)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_chat_messages_page ON chat_messages(chat_id, seq)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_chat_run_events_run_occurred ON chat_run_events(run_id, occurred_at, id)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_chat_approval_outcomes_chat ON chat_approval_outcomes(chat_id, run_id)`.execute(db);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_run_events_run_sequence
    ON chat_run_events(run_id, run_seq)
    WHERE run_seq IS NOT NULL
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_chat_messages_search ON chat_messages USING GIN (to_tsvector('simple', search_text)) WHERE state = 'committed'`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_chat_outbox_owner_cursor ON chat_outbox(owner_type, owner_id, cursor)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_chat_outbox_chat_revision ON chat_outbox(chat_id, revision)`.execute(db);
  await bootstrapChatReadState(db);
  await bootstrapChatDriveProjects(db);
  await bootstrapChatExecutionDefaults(db);
  await bootstrapCompanyDriveSharingIndexes(db);
  await bootstrapBrowserApprovalMetadata(db);
  await bootstrapMasterChats(db);
  await bootstrapChatBranching(db);
  await bootstrapMemory(db);
  await bootstrapChatDefaults(db);
}

// Existing history starts read once on upgrade; subsequent bootstraps preserve user choices.
export async function bootstrapChatReadState<Database extends ChatDatabase>(db: Kysely<Database>): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql`ALTER TABLE chat_user_state ADD COLUMN IF NOT EXISTS marked_unread BOOLEAN NOT NULL DEFAULT FALSE`.execute(trx);
    await sql`ALTER TABLE chat_user_state ADD COLUMN IF NOT EXISTS read_state_version BIGINT`.execute(trx);
    await sql`UPDATE chat_user_state SET read_through_seq = GREATEST(read_through_seq,
    COALESCE((SELECT MAX(seq) FROM chat_messages WHERE chat_messages.chat_id = chat_user_state.chat_id), 0)),
    read_state_version = 0 WHERE read_state_version IS NULL`.execute(trx);
    await sql`ALTER TABLE chat_user_state ALTER COLUMN read_state_version SET DEFAULT 0`.execute(trx);
    await sql`ALTER TABLE chat_user_state ALTER COLUMN read_state_version SET NOT NULL`.execute(trx);
  });
}
