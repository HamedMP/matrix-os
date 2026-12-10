/**
 * Owner Postgres schema for agents orchestration (spec 2782 Data model). Stacks
 * A, B and C land in parallel, so the runner applies every missing version in
 * ascending order, not "everything above the max". Versions are additive only:
 * an older host bundle keeps using the tables it knows.
 */
import { sql, type ColumnType, type Kysely, type Transaction } from "kysely";

type Timestamp = ColumnType<Date, Date | string, Date | string>;
/** A nullable timestamp added by a later migration: inserts may leave it out. */
type OptionalTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;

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

export interface AgentApprovalsTable {
  id: string;
  owner_id: string;
  node_id: string;
  workspace_id: string;
  tab_id: string;
  harness: string;
  request_id: string;
  session_generation: string;
  action_summary: string;
  action_digest: string;
  options: ColumnType<unknown, string, string>;
  state: string;
  decision: string | null;
  decided_via: string | null;
  client_request_id: string | null;
  revision: number;
  hold_until: Timestamp;
  expires_at: Timestamp;
  created_at: Timestamp;
  decided_at: Timestamp | null;
  applied_at: Timestamp | null;
  /** The card takes an answer only until this (the hook renews it while it waits); null until the hook's next poll. */
  hook_lease_until: Timestamp | null;
  /** Identifies the poll allowed to shorten this lease when it disconnects. */
  hook_lease_poll_id: ColumnType<string | null, string | null | undefined, string | null>;
}

export interface AgentNodesTable {
  id: string;
  owner_id: string;
  computer_id: string | null;
  workspace_id: string;
  tab_id: string;
  incarnation: string;
  parent_node_id: string | null;
  space_id: string | null;
  name: string;
  labels: ColumnType<unknown, string, string>;
  pool_member_id: ColumnType<string | null, string | null | undefined, string | null>;
  harness: string | null;
  template: string | null;
  placement: string;
  focus: boolean;
  pin_side: boolean;
  lifetime: string;
  keep: boolean;
  state: string;
  exit_code: number | null;
  created_by: string;
  depth: number;
  agent_status: ColumnType<string | null, string | null | undefined, string | null>;
  status_message: ColumnType<string | null, string | null | undefined, string | null>;
  display_name: string | null;
  pinned: boolean;
  archived_at: Timestamp | null;
  deleted_at: Timestamp | null;
  revision: number;
  last_progress_at: Timestamp;
  created_at: Timestamp;
  finished_at: Timestamp | null;
}

export interface AgentSpacesTable {
  board_request_id: ColumnType<string | null, string | undefined, never>;
  board_spec_path: ColumnType<string | null, string | null | undefined, never>;
  board_spec_computer_id: ColumnType<string | null, string | null | undefined, never>;
  id: string;
  board_default: ColumnType<boolean, boolean | undefined, boolean>;
  owner_id: string;
  name: string;
  project_id: string | null;
  revision: number;
  archived_at: Timestamp | null;
  created_at: Timestamp;
}

export interface AgentSpawnRequestsTable {
  owner_id: string;
  client_request_id: string;
  node_id: string | null;
  created_at: Timestamp;
}

export interface AgentRemoteChildrenTable {
  owner_id: string;
  parent_node_id: string;
  child_computer_id: string;
  child_node_id: string;
  created_at: Timestamp;
}

export interface AgentSpaceNotesTable {
  id: string;
  owner_id: string;
  scope: string;
  author: string;
  text: string;
  created_at: Timestamp;
}

export interface AgentNoteScopesTable {
  owner_id: string;
  scope: string;
  evicted: number;
}

export interface AgentWaitEdgesTable {
  id: string;
  owner_id: string;
  waiter_kind: string;
  waiter_id: string;
  waiter_name: string;
  target_kind: string;
  target_id: string;
  target_name: string;
  reason: string;
  lease_expires_at: Timestamp;
  created_at: Timestamp;
}

export interface AgentBroadcastsTable {
  id: string;
  owner_id: string;
  client_request_id: string;
  text: string;
  created_at: Timestamp;
}

export interface AgentBroadcastRecipientsTable {
  broadcast_id: string;
  position: number;
  node_id: string;
  name: string;
  state: string;
  failure: string | null;
  /** The send attempt that owns a `sending` recipient, and when that claim stops counting as in flight (v16). */
  attempt_id: string | null;
  attempt_expires_at: Timestamp | null;
  updated_at: Timestamp;
}

export interface AgentReviewBatchesTable {
  id: string;
  owner_id: string;
  client_request_id: string;
  title: string;
  state: string;
  revision: number;
  created_at: Timestamp;
}

export interface AgentReviewCommentsTable {
  id: string;
  batch_id: string;
  position: number;
  kind: string;
  path: string;
  line: number | null;
  end_line: number | null;
  body: string;
  addressed_node_id: string | null;
  addressed_name: string | null;
  addressed_commit: string | null;
  addressed_at: Timestamp | null;
}

export interface AgentReviewRecipientsTable {
  batch_id: string;
  node_id: string;
  name: string;
  state: string;
}

export interface AgentHandoffsTable {
  id: string;
  owner_id: string;
  client_request_id: string;
  from_node_id: string;
  from_name: string;
  to_node_id: string;
  to_name: string;
  computer_id: string | null;
  delivered: boolean | null;
  receipt_preview: string | null;
  created_at: Timestamp;
}

export interface AgentDecisionsTable {
  id: string;
  owner_id: string;
  client_request_id: string;
  question: string;
  options: ColumnType<string[], string, string>;
  state: string;
  choice: number | null;
  choice_request_id: string | null;
  asker_kind: string;
  workspace_id: string | null;
  tab_id: string | null;
  expires_at: Timestamp;
  chosen_at: Timestamp | null;
  revision: number;
  created_at: Timestamp;
}

export interface AgentRacesTable {
  id: string;
  owner_id: string;
  client_request_id: string;
  project_id: string;
  task: string;
  base_ref: string;
  base_commit: string | null;
  test_command: string | null;
  state: string;
  winner_entry_id: string | null;
  merged_branch: ColumnType<string | null, string | null | undefined, string | null>;
  merged_commit: ColumnType<string | null, string | null | undefined, string | null>;
  /** RAC-6: until when a pick can be undone; cleanup claims the race (CAS) after it. */
  undo_until: OptionalTimestamp;
  undo_revision: ColumnType<number | null, number | null | undefined, number | null>;
  cleanup_claimed_at: OptionalTimestamp;
  cleanup_done_at: OptionalTimestamp;
  revision: number;
  created_at: Timestamp;
  finished_at: Timestamp | null;
}

export interface AgentRaceEntriesTable {
  id: string;
  race_id: string;
  position: number;
  harness: string;
  model: string | null;
  computer_id: string | null;
  branch: string;
  worktree_id: string | null;
  worktree_path: string | null;
  node_id: string | null;
  workspace_id: string | null;
  tab_id: string | null;
  state: string;
  failure: string | null;
  started_at: Timestamp | null;
  finished_at: Timestamp | null;
  cost_usd: number | null;
  tokens: number | null;
  tests_passed: number | null;
  tests_total: number | null;
  files_changed: number | null;
  additions: number | null;
  deletions: number | null;
  /** RAC-4: set once the test command finished, whether or not its output had counts. */
  tests_finished_at: OptionalTimestamp;
  tests_exit_code: ColumnType<number | null, number | null | undefined, number | null>;
  /** RAC-6: what cleanup did with a losing worktree ('kept' when removing it could lose work). */
  cleanup: ColumnType<string | null, string | null | undefined, string | null>;
  /**
   * Set under the race row lock just before the entry's terminal starts: from then on a cancel
   * waits for (or, after a restart, reconciles) this launch instead of assuming nothing runs.
   */
  launch_claimed_at: OptionalTimestamp;
}

export interface AgentRaceBenchmarksTable {
  id: string;
  owner_id: string;
  race_id: string;
  project_id: string;
  task: string;
  base_commit: string | null;
  test_command: string | null;
  entries: ColumnType<unknown, string, string>;
  created_at: Timestamp;
}

interface AgentsSchemaMigrationsTable {
  version: number;
  name: string;
  applied_at: ColumnType<Date, never, never>;
}

export interface AgentsDatabase {
  agent_account_limit_pauses: {
    owner_id: string; limit_event_id: string; decision_id: string | null;
    signal: ColumnType<unknown, string, never>; origin: ColumnType<unknown, string, never>;
  };
  agent_account_resumes: {
    owner_id: string;
    event_id: string;
    offer: ColumnType<unknown, string, never>;
    origin: ColumnType<unknown, string, never>;
    attempted_at: Timestamp;
    receipt: ColumnType<unknown, string | undefined, string>;
  };
  agent_events: AgentEventsTable;
  agent_inbox_items: AgentInboxItemsTable;
  agent_approvals: AgentApprovalsTable;
  agent_nodes: AgentNodesTable;
  agent_spaces: AgentSpacesTable;
  agent_spawn_requests: AgentSpawnRequestsTable;
  agent_remote_children: AgentRemoteChildrenTable;
  agent_space_notes: AgentSpaceNotesTable;
  agent_note_scopes: AgentNoteScopesTable;
  agent_wait_edges: AgentWaitEdgesTable;
  agent_races: AgentRacesTable;
  agent_race_entries: AgentRaceEntriesTable;
  agent_race_benchmarks: AgentRaceBenchmarksTable;
  agent_decisions: AgentDecisionsTable;
  agent_broadcasts: AgentBroadcastsTable;
  agent_broadcast_recipients: AgentBroadcastRecipientsTable;
  agent_review_batches: AgentReviewBatchesTable;
  agent_review_comments: AgentReviewCommentsTable;
  agent_review_recipients: AgentReviewRecipientsTable;
  agent_handoffs: AgentHandoffsTable;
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

async function createApprovals(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`CREATE TABLE agent_approvals (
    id uuid PRIMARY KEY,
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    node_id text NOT NULL CHECK (char_length(node_id) <= 400),
    workspace_id text NOT NULL CHECK (char_length(workspace_id) <= 128),
    tab_id text NOT NULL CHECK (char_length(tab_id) <= 128),
    harness text NOT NULL CHECK (harness IN ('claude','codex','opencode')),
    request_id text NOT NULL CHECK (char_length(request_id) <= 128),
    session_generation text NOT NULL CHECK (char_length(session_generation) <= 64),
    action_summary text NOT NULL CHECK (char_length(action_summary) BETWEEN 1 AND 240),
    action_digest char(64) NOT NULL,
    options jsonb NOT NULL CHECK (jsonb_array_length(options) BETWEEN 1 AND 3),
    state text NOT NULL CHECK (state IN ('pending','decided','applied','resolved_elsewhere','stale','expired')),
    decision text CHECK (decision IN ('allow_once','allow_session','allow_project','deny')),
    decided_via text CHECK (char_length(decided_via) <= 64),
    client_request_id text CHECK (char_length(client_request_id) <= 64),
    revision integer NOT NULL CHECK (revision >= 1),
    hold_until timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL,
    decided_at timestamptz,
    applied_at timestamptz,
    UNIQUE (owner_id, node_id, request_id),
    UNIQUE (owner_id, client_request_id),
    -- stale: a decision nobody applied before expires_at; it keeps the decision it had.
    CHECK ((state IN ('pending','expired','resolved_elsewhere') AND decision IS NULL)
      OR (state IN ('decided','applied') AND decision IS NOT NULL) OR state = 'stale')
  )`.execute(trx);
  await sql`CREATE INDEX agent_approvals_pending ON agent_approvals(owner_id, hold_until) WHERE state = 'pending'`.execute(trx);
}

async function createNodes(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`CREATE TABLE agent_spaces (
    id uuid PRIMARY KEY,
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
    project_id text CHECK (char_length(project_id) <= 64),
    revision integer NOT NULL CHECK (revision >= 1),
    archived_at timestamptz,
    created_at timestamptz NOT NULL
  )`.execute(trx);
  await sql`CREATE TABLE agent_nodes (
    id text PRIMARY KEY CHECK (char_length(id) <= 400),
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    computer_id text CHECK (char_length(computer_id) <= 64),
    workspace_id text NOT NULL CHECK (char_length(workspace_id) <= 128),
    tab_id text NOT NULL CHECK (char_length(tab_id) <= 128),
    incarnation text NOT NULL CHECK (char_length(incarnation) <= 64),
    parent_node_id text CHECK (char_length(parent_node_id) <= 400),
    space_id uuid REFERENCES agent_spaces(id) ON DELETE SET NULL,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
    labels jsonb NOT NULL,
    harness text CHECK (char_length(harness) <= 32),
    template text CHECK (char_length(template) <= 64),
    placement text NOT NULL CHECK (placement IN ('split_right','split_below','tab','space','computer')),
    focus boolean NOT NULL,
    pin_side boolean NOT NULL,
    lifetime text NOT NULL CHECK (lifetime IN ('outlive','end_with_parent')),
    keep boolean NOT NULL,
    state text NOT NULL CHECK (state IN ('starting','live','finished','removed','failed')),
    exit_code integer,
    created_by text NOT NULL CHECK (created_by IN ('user','agent')),
    depth integer NOT NULL CHECK (depth BETWEEN 0 AND 4),
    display_name text CHECK (char_length(display_name) <= 64),
    pinned boolean NOT NULL DEFAULT false,
    archived_at timestamptz,
    deleted_at timestamptz,
    revision integer NOT NULL CHECK (revision >= 1),
    last_progress_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL,
    finished_at timestamptz,
    UNIQUE (owner_id, workspace_id, tab_id, incarnation)
  )`.execute(trx);
  await sql`CREATE INDEX agent_nodes_parent ON agent_nodes(owner_id, parent_node_id) WHERE deleted_at IS NULL`.execute(trx);
  await sql`CREATE INDEX agent_nodes_tab ON agent_nodes(owner_id, workspace_id, tab_id) WHERE deleted_at IS NULL`.execute(trx);
  await sql`CREATE TABLE agent_spawn_requests (
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    client_request_id text NOT NULL CHECK (char_length(client_request_id) <= 64),
    node_id text CHECK (char_length(node_id) <= 400),
    created_at timestamptz NOT NULL,
    PRIMARY KEY (owner_id, client_request_id)
  )`.execute(trx);
  await sql`CREATE TABLE agent_remote_children (
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    parent_node_id text NOT NULL CHECK (char_length(parent_node_id) <= 400),
    child_computer_id text NOT NULL CHECK (char_length(child_computer_id) <= 64),
    child_node_id text NOT NULL CHECK (char_length(child_node_id) <= 400),
    created_at timestamptz NOT NULL,
    PRIMARY KEY (owner_id, parent_node_id, child_computer_id, child_node_id)
  )`.execute(trx);
}

async function createNotes(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`CREATE TABLE agent_space_notes (
    id uuid PRIMARY KEY,
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    scope text NOT NULL CHECK (char_length(scope) <= 420),
    author text NOT NULL CHECK (char_length(author) BETWEEN 1 AND 80),
    text text NOT NULL CHECK (octet_length(text) BETWEEN 1 AND 2048),
    created_at timestamptz NOT NULL
  )`.execute(trx);
  await sql`CREATE INDEX agent_space_notes_scope ON agent_space_notes(owner_id, scope, created_at, id)`.execute(trx);
  await sql`CREATE TABLE agent_note_scopes (
    owner_id text NOT NULL, scope text NOT NULL CHECK (char_length(scope) <= 420),
    evicted integer NOT NULL CHECK (evicted >= 0), PRIMARY KEY (owner_id, scope)
  )`.execute(trx);
  // Live status on each node (LIV-1): what the child card and the watchdog read.
  await sql`ALTER TABLE agent_nodes ADD COLUMN agent_status text CHECK (char_length(agent_status) <= 16),
    ADD COLUMN status_message text CHECK (char_length(status_message) <= 180)`.execute(trx);
}

async function createWaitEdges(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`CREATE TABLE agent_wait_edges (
    id uuid PRIMARY KEY,
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    waiter_kind text NOT NULL CHECK (waiter_kind IN ('node','rabbit','approval','decision','worktree')),
    waiter_id text NOT NULL CHECK (char_length(waiter_id) <= 400),
    waiter_name text NOT NULL CHECK (char_length(waiter_name) <= 64),
    target_kind text NOT NULL CHECK (target_kind IN ('node','rabbit','approval','decision','worktree')),
    target_id text NOT NULL CHECK (char_length(target_id) <= 400),
    target_name text NOT NULL CHECK (char_length(target_name) <= 64),
    reason text NOT NULL CHECK (reason IN ('wait','wait_children','approval','decision','lease')),
    lease_expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL,
    UNIQUE (owner_id, waiter_kind, waiter_id, target_kind, target_id, reason)
  )`.execute(trx);
  await sql`CREATE INDEX agent_wait_edges_lease ON agent_wait_edges(owner_id, lease_expires_at)`.execute(trx);
}

/**
 * LIV-3: every wait holds its own edge, so two waits on one pair end independently.
 * Drops the one-edge-per-pair unique constraint (its generated name is looked up).
 */
async function allowParallelWaitEdges(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`DO $$ DECLARE found text; BEGIN
    FOR found IN SELECT conname FROM pg_constraint WHERE conrelid = 'agent_wait_edges'::regclass AND contype = 'u' LOOP
      EXECUTE format('ALTER TABLE agent_wait_edges DROP CONSTRAINT %I', found);
    END LOOP;
  END $$`.execute(trx);
  await sql`CREATE INDEX agent_wait_edges_pair ON agent_wait_edges(owner_id, waiter_kind, waiter_id, target_kind, target_id)`.execute(trx);
}

/** Review round 2 (#4180): the launch claim a racer takes before its terminal starts. */
async function addRaceLaunchClaim(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`ALTER TABLE agent_race_entries ADD COLUMN launch_claimed_at timestamptz`.execute(trx);
  // Entries that already started (or failed after their launch) held that claim in effect.
  await sql`UPDATE agent_race_entries SET launch_claimed_at = COALESCE(started_at, now()) WHERE node_id IS NOT NULL`.execute(trx);
}

/** APR-4: a card is answerable only while its hook's lease runs (additive; older rows have none until their hook polls again). */
async function addApprovalHookLease(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`ALTER TABLE agent_approvals ADD COLUMN hook_lease_until timestamptz`.execute(trx);
}

/** Give each renewal a distinct owner, including renewals with identical deadlines. */
async function addApprovalHookLeasePoll(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`ALTER TABLE agent_approvals ADD COLUMN hook_lease_poll_id uuid`.execute(trx);
}

/** BRD-1 broadcasts (C5). */
async function createBroadcasts(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`CREATE TABLE agent_broadcasts (
    id uuid PRIMARY KEY,
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    client_request_id text NOT NULL CHECK (char_length(client_request_id) <= 64),
    text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 2000),
    created_at timestamptz NOT NULL,
    UNIQUE (owner_id, client_request_id)
  )`.execute(trx);
  await sql`CREATE TABLE agent_broadcast_recipients (
    broadcast_id uuid NOT NULL REFERENCES agent_broadcasts(id) ON DELETE CASCADE,
    position smallint NOT NULL CHECK (position BETWEEN 0 AND 19),
    node_id text NOT NULL CHECK (char_length(node_id) <= 400),
    name text NOT NULL CHECK (char_length(name) <= 64),
    state text NOT NULL CHECK (state IN ('pending','sending','delivered','failed','uncertain')),
    failure text CHECK (failure IN ('not_found','not_live','send_failed')),
    updated_at timestamptz NOT NULL,
    PRIMARY KEY (broadcast_id, node_id)
  )`.execute(trx);
  await sql`CREATE INDEX agent_broadcasts_owner ON agent_broadcasts(owner_id, created_at DESC)`.execute(trx);
}

/** BRD-2 batched review comments (C5). */
async function createReviewBatches(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`CREATE TABLE agent_review_batches (
    id uuid PRIMARY KEY,
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    client_request_id text NOT NULL CHECK (char_length(client_request_id) <= 64),
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
    state text NOT NULL CHECK (state IN ('draft','sent')),
    revision integer NOT NULL CHECK (revision >= 1),
    created_at timestamptz NOT NULL,
    UNIQUE (owner_id, client_request_id)
  )`.execute(trx);
  await sql`CREATE TABLE agent_review_comments (
    id uuid PRIMARY KEY,
    batch_id uuid NOT NULL REFERENCES agent_review_batches(id) ON DELETE CASCADE,
    position smallint NOT NULL CHECK (position BETWEEN 0 AND 99),
    kind text NOT NULL CHECK (kind IN ('diff','markdown')),
    path text NOT NULL CHECK (char_length(path) BETWEEN 1 AND 1024),
    line integer CHECK (line >= 1),
    end_line integer CHECK (end_line >= 1),
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
    addressed_node_id text CHECK (char_length(addressed_node_id) <= 400),
    addressed_name text CHECK (char_length(addressed_name) <= 64),
    addressed_commit text CHECK (addressed_commit ~ '^[0-9a-f]{7,40}$'),
    addressed_at timestamptz,
    UNIQUE (batch_id, position)
  )`.execute(trx);
  await sql`CREATE TABLE agent_review_recipients (
    batch_id uuid NOT NULL REFERENCES agent_review_batches(id) ON DELETE CASCADE,
    node_id text NOT NULL CHECK (char_length(node_id) <= 400),
    name text NOT NULL CHECK (char_length(name) <= 64),
    state text NOT NULL CHECK (state IN ('delivered','failed')),
    PRIMARY KEY (batch_id, node_id)
  )`.execute(trx);
}

/** RAC-7 merged branch (B4). */
async function addRaceMerges(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`ALTER TABLE agent_races ADD COLUMN merged_branch text CHECK (char_length(merged_branch) <= 200)`.execute(trx);
  await sql`ALTER TABLE agent_races ADD COLUMN merged_commit char(40)`.execute(trx);
}

/** Review fixes (#4180): a persisted undo deadline and cleanup claim, test exit status, the 'exit' failure. */
async function addRaceCleanupAndTestStatus(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`ALTER TABLE agent_races ADD COLUMN undo_until timestamptz`.execute(trx);
  await sql`ALTER TABLE agent_races ADD COLUMN cleanup_claimed_at timestamptz`.execute(trx);
  await sql`ALTER TABLE agent_races ADD COLUMN cleanup_done_at timestamptz`.execute(trx);
  await sql`ALTER TABLE agent_race_entries ADD COLUMN tests_finished_at timestamptz`.execute(trx);
  await sql`ALTER TABLE agent_race_entries ADD COLUMN tests_exit_code integer`.execute(trx);
  await sql`ALTER TABLE agent_race_entries ADD COLUMN cleanup text CHECK (cleanup IN ('removed','kept'))`.execute(trx);
  await sql`UPDATE agent_race_entries SET tests_finished_at = COALESCE(finished_at, now()) WHERE tests_total IS NOT NULL`.execute(trx);
  await sql`ALTER TABLE agent_race_entries DROP CONSTRAINT IF EXISTS agent_race_entries_failure_check`.execute(trx);
  await sql`ALTER TABLE agent_race_entries ADD CONSTRAINT agent_race_entries_failure_check CHECK (failure IN ('worktree','spawn','crash','exit'))`.execute(trx);
}

/** ORC-2 handoffs (C2). */
async function createHandoffs(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`CREATE TABLE agent_handoffs (
    id uuid PRIMARY KEY,
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    client_request_id text NOT NULL CHECK (char_length(client_request_id) <= 64),
    from_node_id text NOT NULL CHECK (char_length(from_node_id) <= 400),
    from_name text NOT NULL CHECK (char_length(from_name) <= 64),
    to_node_id text NOT NULL CHECK (char_length(to_node_id) <= 400),
    to_name text NOT NULL CHECK (char_length(to_name) <= 64),
    computer_id text CHECK (char_length(computer_id) <= 64),
    delivered boolean NOT NULL,
    created_at timestamptz NOT NULL,
    UNIQUE (owner_id, client_request_id)
  )`.execute(trx);
}

/** ORC-3 decision gates (C2). */
async function createDecisions(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`CREATE TABLE agent_decisions (
    id uuid PRIMARY KEY,
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    client_request_id text NOT NULL CHECK (char_length(client_request_id) <= 64),
    question text NOT NULL CHECK (char_length(question) BETWEEN 1 AND 300),
    options jsonb NOT NULL CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) BETWEEN 2 AND 4),
    state text NOT NULL CHECK (state IN ('open','chosen','expired')),
    choice smallint CHECK (choice BETWEEN 0 AND 3),
    choice_request_id text CHECK (char_length(choice_request_id) <= 64),
    asker_kind text NOT NULL CHECK (asker_kind IN ('pane','owner')),
    workspace_id text CHECK (char_length(workspace_id) <= 128),
    tab_id text CHECK (char_length(tab_id) <= 128),
    expires_at timestamptz NOT NULL,
    chosen_at timestamptz,
    revision integer NOT NULL CHECK (revision >= 1),
    created_at timestamptz NOT NULL,
    UNIQUE (owner_id, client_request_id),
    CHECK ((state = 'chosen') = (choice IS NOT NULL)),
    CHECK ((asker_kind = 'pane') = (workspace_id IS NOT NULL AND tab_id IS NOT NULL))
  )`.execute(trx);
  await sql`CREATE INDEX agent_decisions_open ON agent_decisions(owner_id, expires_at) WHERE state = 'open'`.execute(trx);
}

async function createRaces(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`CREATE TABLE agent_races (
    id uuid PRIMARY KEY,
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    client_request_id text NOT NULL CHECK (char_length(client_request_id) <= 64),
    project_id text NOT NULL CHECK (char_length(project_id) <= 64),
    task text NOT NULL CHECK (octet_length(task) BETWEEN 1 AND 8192),
    base_ref text NOT NULL CHECK (char_length(base_ref) <= 200),
    base_commit char(40),
    test_command text CHECK (char_length(test_command) <= 512),
    state text NOT NULL CHECK (state IN ('running','finished','picked','cancelled')),
    winner_entry_id uuid,
    revision integer NOT NULL CHECK (revision >= 1),
    created_at timestamptz NOT NULL,
    finished_at timestamptz,
    UNIQUE (owner_id, client_request_id)
  )`.execute(trx);
  await sql`CREATE INDEX agent_races_owner ON agent_races(owner_id, created_at DESC)`.execute(trx);
  await sql`CREATE TABLE agent_race_entries (
    id uuid PRIMARY KEY,
    race_id uuid NOT NULL REFERENCES agent_races(id) ON DELETE CASCADE,
    position smallint NOT NULL CHECK (position BETWEEN 0 AND 3),
    harness text NOT NULL CHECK (char_length(harness) <= 32),
    model text CHECK (char_length(model) <= 64),
    computer_id text CHECK (char_length(computer_id) <= 64),
    branch text NOT NULL CHECK (char_length(branch) <= 200),
    worktree_id text CHECK (char_length(worktree_id) <= 64),
    worktree_path text CHECK (char_length(worktree_path) <= 1024),
    node_id text CHECK (char_length(node_id) <= 400),
    workspace_id text, tab_id text,
    state text NOT NULL CHECK (state IN ('pending','running','done','failed')),
    failure text CHECK (failure IN ('worktree','spawn','crash')),
    started_at timestamptz, finished_at timestamptz,
    cost_usd numeric, tokens integer, tests_passed integer, tests_total integer,
    files_changed integer, additions integer, deletions integer,
    UNIQUE (race_id, position)
  )`.execute(trx);
  await sql`CREATE TABLE agent_race_benchmarks (
    id uuid PRIMARY KEY,
    owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    race_id uuid NOT NULL,
    project_id text NOT NULL,
    task text NOT NULL CHECK (octet_length(task) <= 8192),
    base_commit char(40),
    test_command text,
    entries jsonb NOT NULL,
    created_at timestamptz NOT NULL
  )`.execute(trx);
}

/** BRD-1: a durable per-recipient send claim, so a retry can tell a send in flight from one that died. Additive. */
async function addBroadcastAttemptClaims(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`ALTER TABLE agent_broadcast_recipients ADD COLUMN attempt_id uuid, ADD COLUMN attempt_expires_at timestamptz`.execute(trx);
}

async function addHandoffDeliveryState(trx: Transaction<AgentsDatabase>): Promise<void> {
  await sql`ALTER TABLE agent_handoffs
    ALTER COLUMN delivered DROP NOT NULL,
    ADD COLUMN receipt_preview text CHECK (char_length(receipt_preview) <= 180)`.execute(trx);
}

/** Each version belongs to exactly one layer (A1 v1, A2 v2, A3 v3, A4 v4, A6 v5, B1 v6, C5 v7). */
export const AGENTS_MIGRATIONS: readonly AgentsMigration[] = [
  { version: 1, name: "events_and_inbox", up: createEventsAndInbox },
  { version: 2, name: "approvals", up: createApprovals },
  { version: 3, name: "nodes_and_spaces", up: createNodes },
  { version: 4, name: "notes_and_node_status", up: createNotes },
  { version: 5, name: "wait_edges", up: createWaitEdges },
  { version: 6, name: "races", up: createRaces },
  // v7: C5 broadcast (review batches add their tables in a later version); applied in order even after v8.
  { version: 7, name: "broadcasts", up: createBroadcasts },
  { version: 8, name: "decisions", up: createDecisions },
  { version: 9, name: "review_batches", up: createReviewBatches },
  { version: 10, name: "handoffs", up: createHandoffs },
  { version: 11, name: "race_merges", up: addRaceMerges },
  { version: 12, name: "race_cleanup_and_test_status", up: addRaceCleanupAndTestStatus },
  { version: 13, name: "parallel_wait_edges", up: allowParallelWaitEdges },
  { version: 14, name: "race_launch_claim", up: addRaceLaunchClaim },
  { version: 15, name: "approval_hook_lease", up: addApprovalHookLease },
  { version: 16, name: "broadcast_attempt_claims", up: addBroadcastAttemptClaims },
  { version: 17, name: "approval_hook_lease_poll_id", up: addApprovalHookLeasePoll },
  { version: 18, name: "handoff_delivery_state", up: addHandoffDeliveryState },
  { version: 19, name: "race_pick_undo_revision", up: async (trx) => {
    await sql`ALTER TABLE agent_races ADD COLUMN undo_revision integer`.execute(trx);
  } },
  { version: 20, name: "node_pool_member", async up(trx) {
    await sql`ALTER TABLE agent_nodes ADD COLUMN pool_member_id text
      CHECK (pool_member_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$')`.execute(trx);
    await sql`CREATE INDEX agent_nodes_live_pool_member ON agent_nodes (owner_id, computer_id, pool_member_id, harness)
      WHERE deleted_at IS NULL AND state IN ('starting', 'live')`.execute(trx);
  } },
  { version: 21, name: "account_resume_receipts", up: async (trx) => {
    await sql`CREATE TABLE agent_account_resumes (
      owner_id text NOT NULL, event_id uuid NOT NULL, offer jsonb NOT NULL, origin jsonb NOT NULL,
      attempted_at timestamptz NOT NULL, receipt jsonb, PRIMARY KEY (owner_id, event_id)
    )`.execute(trx);
  } },
  { version: 22, name: "account_limit_pause_origins", up: async (trx) => {
    await sql`CREATE TABLE agent_account_limit_pauses (
      owner_id text NOT NULL, limit_event_id uuid NOT NULL, decision_id uuid,
      signal jsonb NOT NULL, origin jsonb NOT NULL, PRIMARY KEY (owner_id, limit_event_id), UNIQUE (owner_id, decision_id)
    )`.execute(trx);
  } },
  { version: 23, name: "board_default_space", up: async (trx) => {
    await sql`ALTER TABLE agent_spaces ADD COLUMN board_default boolean NOT NULL DEFAULT false`.execute(trx);
    await sql`CREATE UNIQUE INDEX agent_spaces_active_board_default ON agent_spaces (owner_id)
      WHERE board_default AND archived_at IS NULL`.execute(trx);
  } },
  { version: 24, name: "named_board_programs", up: async (trx) => {
    await sql`ALTER TABLE agent_spaces ADD COLUMN board_request_id uuid,
      ADD COLUMN board_spec_path text CHECK (char_length(board_spec_path) BETWEEN 1 AND 512),
      ADD COLUMN board_spec_computer_id text,
      ADD CHECK ((board_spec_path IS NULL) = (board_spec_computer_id IS NULL))`.execute(trx);
    await sql`CREATE UNIQUE INDEX agent_spaces_board_request ON agent_spaces(owner_id, board_request_id)`.execute(trx);
  } },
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
