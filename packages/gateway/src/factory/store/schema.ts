/**
 * Kysely table types for the factory store (spec 2730 "Data model"). The main
 * computer uses every coordinator table; employee computers use the runner
 * `factory_inbox` and `factory_outbox`. One owner database, so rows carry no owner id.
 */
import type { ColumnType, Kysely, Transaction } from "kysely";

type Timestamp = ColumnType<Date, Date | string, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
type Counter = ColumnType<number, number | undefined, number>;
type Json<T> = ColumnType<T, string, string>;
type NullableJson<T> = ColumnType<T | null, string | null | undefined, string | null>;

export interface FileVersionTable {
  version: number;
  sha: string;
  content: string;
  message: string;
  author: string;
  parent_version: number | null;
  created_at: Timestamp;
}

/** The slice of spec 2699's `project_tasks` the claim transaction reads and locks. */
export interface ClaimableTaskTable {
  owner_id: string;
  id: string;
  project_id: string;
  status: string;
  assignee: string | null;
  revision: ColumnType<number | string, never, number>;
  archived_at: ColumnType<Date | string | null, never, never>;
  deleted_at: ColumnType<Date | string | null, never, never>;
}

export interface FactoryDatabase {
  factory_schema_migrations: { version: number; name: string; applied_at: ColumnType<Date, never, never> };
  factory_definition_versions: FileVersionTable & { factory_id: string };
  factory_role_versions: FileVersionTable & { role_id: string };
  factory_employees: {
    id: string;
    name: string;
    runtime_slot: string;
    local: boolean;
    access_source: string;
    status: string;
    status_detail: string | null;
    last_seen_at: NullableTimestamp;
    created_at: Timestamp;
    retired_at: NullableTimestamp;
    revision: Counter;
    title: ColumnType<string | null, string | null | undefined, string | null>;
    bio: ColumnType<string | null, string | null | undefined, string | null>;
    signature_style: ColumnType<string, string | undefined, string>;
    avatar_type: ColumnType<string | null, string | null | undefined, string | null>;
    avatar_etag: ColumnType<string | null, string | null | undefined, string | null>;
    avatar_public_url: ColumnType<string | null, string | null | undefined, string | null>;
  };
  /** Manual links of a Matrix person to a GitHub login and a Linear user (owner's computer only). */
  factory_person_links: {
    user_id: string;
    github_login: string | null;
    github_permission: string | null;
    github_writer: ColumnType<boolean, boolean | undefined, boolean>;
    github_verified_at: NullableTimestamp;
    linear_organization_id: string | null;
    linear_user_id: string | null;
    linear_display_name: string | null;
    updated_by: string;
    updated_at: Timestamp;
  };
  factory_employee_roles: { employee_id: string; role_id: string; role_version: number };
  factory_triggers_seen: { source: string; event_id: string; received_at: Timestamp };
  factory_linear_issue_cards: { linear_organization_id: string; linear_issue_id: string; task_id: string };
  factory_slack_card_origins: { task_id: string; slack_channel: string; slack_thread_ts: string; created_at: Timestamp };
  factory_runs: {
    id: string;
    task_id: string;
    project_id: string;
    task_key: string | null;
    title: string;
    factory_id: string;
    factory_version: number;
    source: string;
    status: string;
    current_stage: string | null;
    current_stage_kind: string | null;
    failure_code: string | null;
    pinned_employee_id: string | null;
    card_revision: number;
    branch: string | null;
    pr_number: number | null;
    pr_url: string | null;
    pr_state: string | null;
    outcome: string | null;
    input_tokens: Counter;
    output_tokens: Counter;
    cache_read_tokens: Counter;
    cache_write_tokens: Counter;
    cost_usd: ColumnType<number | string, number | undefined, number>;
    cost_basis: ColumnType<string, string | undefined, string>;
    interventions: Counter;
    event_seq: Counter;
    created_at: Timestamp;
    started_at: NullableTimestamp;
    pr_opened_at: NullableTimestamp;
    finished_at: NullableTimestamp;
    merged_at: NullableTimestamp;
    updated_at: Timestamp;
    revision: Counter;
  };
  factory_stage_runs: {
    id: string;
    run_id: string | null;
    thread_id: string | null;
    stage_id: string;
    stage_kind: string | null;
    kind: string;
    attempt: number;
    employee_id: string | null;
    role_id: string | null;
    role_version: number | null;
    harness: string | null;
    model: string | null;
    access_source: string | null;
    status: string;
    failure_code: string | null;
    result: NullableJson<unknown>;
    terminal_ref: string | null;
    input_tokens: Counter;
    output_tokens: Counter;
    cache_read_tokens: Counter;
    cache_write_tokens: Counter;
    cost_usd: ColumnType<number | string, number | undefined, number>;
    cost_basis: ColumnType<string, string | undefined, string>;
    last_event_seq: Counter;
    created_at: Timestamp;
    started_at: NullableTimestamp;
    finished_at: NullableTimestamp;
    next_attempt_at: NullableTimestamp;
    dispatch_retries: Counter;
  };
  factory_run_events: {
    run_id: string;
    seq: number;
    stage_run_id: string | null;
    type: string;
    at: Timestamp;
    data: Json<unknown>;
  };
  factory_threads: {
    id: string;
    kind: string;
    run_id: string | null;
    employee_id: string | null;
    chat_id: string | null;
    linear_organization_id: string | null;
    linear_session_id: string | null;
    linear_issue_id: string | null;
    slack_channel: string | null;
    slack_thread_ts: string | null;
    next_seq: Counter;
    created_at: Timestamp;
  };
  factory_thread_messages: {
    id: string;
    thread_id: string;
    seq: number;
    author: string;
    author_name: string | null;
    member: boolean;
    channel: string;
    source_id: string;
    body: string;
    command: string | null;
    question_id: string | null;
    agent_delivery: string | null;
    deliveries: Json<Record<string, string>>;
    created_at: Timestamp;
  };
  factory_questions: {
    id: string;
    run_id: string;
    stage_run_id: string | null;
    kind: string;
    prompt: string;
    options: Json<string[]>;
    status: string;
    answer: string | null;
    answered_via: string | null;
    answered_by: string | null;
    created_at: Timestamp;
    expires_at: Timestamp;
    answered_at: NullableTimestamp;
    revision: Counter;
  };
  factory_deliveries: {
    message_id: string;
    channel: string;
    state: string;
    attempts: Counter;
    next_attempt_at: Timestamp;
    external_id: string | null;
    last_code: string | null;
    updated_at: Timestamp;
  };
  factory_inbox: {
    stage_run_id: string;
    kind: string;
    message: Json<unknown>;
    status: string;
    terminal_ref: string | null;
    next_seq: Counter;
    created_at: Timestamp;
    updated_at: Timestamp;
    finished_at: NullableTimestamp;
  };
  factory_outbox: {
    id: ColumnType<number, never, never>;
    stage_run_id: string;
    seq: number;
    event_kind: string;
    terminal: boolean;
    message: Json<unknown>;
    attempts: Counter;
    next_attempt_at: Timestamp;
    created_at: Timestamp;
  };
  /** Read and row-locked by `claimRun`; created and owned by spec 2699's migrations. */
  project_tasks: ClaimableTaskTable;
}

export type FactoryDb = Kysely<FactoryDatabase>;
export type FactoryExecutor = Kysely<FactoryDatabase> | Transaction<FactoryDatabase>;
