import type { ColumnType, Generated } from "kysely";

type Timestamp = ColumnType<Date, Date | string, Date | string>;
type Nullable<T> = ColumnType<T | null, T | null | undefined, T | null>;

export interface BrainSchemaMigrationsTable {
  id: string;
  applied_at: Generated<Date>;
}
export interface BrainSettingsTable {
  owner_id: string;
  paused_at: Nullable<Date>;
  ask_route: Nullable<unknown>;
  /** The highest event seq retention removed for this owner: older cursors must resync. */
  events_swept_seq: Nullable<string>;
  revision: Generated<number>;
  updated_at: Generated<Date>;
}
export interface BrainSourcesTable {
  id: Generated<string>;
  scope_kind: "personal" | "company";
  scope_id: string;
  kind: string;
  connection_id: Nullable<string>;
  google_origin_id: Nullable<string>;
  google_consent_id: Nullable<string>;
  retired_kind: Nullable<string>;
  consent: Generated<unknown>;
  status: Generated<string>;
  cursor: Nullable<string>;
  last_sync_at: Nullable<Date>;
  acl_status: Nullable<string>;
  acl_synced_at: Nullable<Date>;
  item_count: Generated<number>;
  error_code: Nullable<string>;
  owner_member_id: Nullable<string>;
  forget_after: Nullable<Date>;
  forget_previous_status: Nullable<string>;
  forget_lease_until: Nullable<Date>;
  forget_revoke: Generated<boolean>;
  revision: Generated<number>;
  created_at: Generated<Date>;
}
export interface BrainItemsTable {
  id: Generated<string>;
  source_id: string;
  scope_id: string;
  external_id: string;
  kind: string;
  title: string;
  body: string;
  /** The full note text when it is longer than `body`; search reads `coalesce(search_text, body)`. */
  search_text: Nullable<string>;
  path: Nullable<string>;
  permalink: Nullable<string>;
  computer_id: Nullable<string>;
  occurred_at: Timestamp;
  content_hash: string;
  acl_principals: Generated<string[]>;
  space_id: Nullable<string>;
  google_origin: Generated<boolean>;
  source_doc: Nullable<unknown>;
  deleted_at: Nullable<Date>;
  updated_at: Generated<Date>;
}
/** Bounded, overlapping pieces of a note with its own search vector per passage. */
export interface BrainItemPassagesTable {
  item_id: string;
  seq: number;
  content: string;
}
export interface BrainLinksTable {
  from_item_id: string;
  kind: "wikilink" | "mention" | "unlinked" | "derived";
  to_target: string;
  to_item_id: Nullable<string>;
}
export interface BrainEventsTable {
  seq: Generated<string>;
  owner_id: string;
  type: string;
  payload: unknown;
  created_at: Generated<Date>;
}

export interface BrainCapturesTable {
  id: Generated<string>;
  owner_id: string;
  client_capture_id: string;
  channel: string;
  text: string;
  target_path: string;
  local_date: ColumnType<string, string, string>;
  status: Generated<"pending" | "saved" | "undone">;
  created_at: Generated<Date>;
}

export interface BrainOnboardingSessionsTable {
  id: Generated<string>;
  owner_id: string;
  stage: string;
  noted: ColumnType<unknown, string, string>;
  confirmed_people: ColumnType<unknown, string | undefined, string>;
  confirmed_entity_people: Generated<unknown>;
  transcript: ColumnType<unknown, string, string>;
  noted_by: ColumnType<unknown, string, string>;
  status: Generated<"active" | "completed" | "expired">;
  revision: Generated<number>;
  started_at: Generated<Date>;
  expires_at: Timestamp;
}

export interface BrainSuggestionsTable {
  id: Generated<string>;
  session_id: string;
  owner_id: string;
  kind: "app";
  key: string;
  payload: ColumnType<unknown, string, string>;
  status: Generated<"pending" | "accepted" | "declined">;
  previous_status: Nullable<string>;
  undo_until: Nullable<Date>;
  revision: Generated<number>;
  created_at: Generated<Date>;
}

export interface BrainEntitiesTable {
  id: Generated<string>;
  owner_id: string;
  kind: "person" | "subscription" | "important_date" | "recurring";
  key: string;
  status: Generated<"candidate" | "confirmed" | "dismissed">;
  data: ColumnType<unknown, string, string>;
  evidence: ColumnType<unknown, string | undefined, string>;
  note_path: Nullable<string>;
  google_source_id: Nullable<string>;
  owner_edited: Generated<boolean>;
  revision: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  deleted_at: Nullable<Date>;
}

export interface BrainAppLinksTable {
  app: "brain-people" | "brain-subscriptions";
  name_key: string;
  created_at: Generated<Date>;
}

export interface BrainSourceJobsTable {
  source_id: string;
  checkpoint: Generated<unknown>;
  started_at: Timestamp;
  progressed_at: Timestamp;
  lease_until: Nullable<Date>;
  retry_at: Nullable<Date>;
  timeout_attempts: Generated<number>;
  discovered: Generated<number>;
  revision: Generated<number>;
}

export interface BrainSourceArtifactsTable {
  id: Generated<string>;
  source_id: string;
  kind: "app" | "note" | "reminder";
  ref: string;
  app: Nullable<"brain-people" | "brain-subscriptions">;
  write_until: Nullable<Date>;
  note_publication: Nullable<"prepared" | "publishing" | "published">;
  note_base_etag: Nullable<string>;
  name_key: Nullable<string>;
}

export interface BrainDatabase {
  brain_file_move_intents: {
    id: Generated<string>;
    owner_id: string;
    from_path: string;
    to_path: string;
    disk_identity: string;
    refs: ColumnType<BrainMoveRef[], string, never>;
  };
  brain_source_artifacts: BrainSourceArtifactsTable;
  brain_source_jobs: BrainSourceJobsTable;
  brain_app_links: BrainAppLinksTable;
  brain_entities: BrainEntitiesTable;
  brain_suggestions: BrainSuggestionsTable;
  brain_onboarding_sessions: BrainOnboardingSessionsTable;
  brain_captures: BrainCapturesTable;
  brain_schema_migrations: BrainSchemaMigrationsTable;
  brain_settings: BrainSettingsTable;
  brain_sources: BrainSourcesTable;
  brain_items: BrainItemsTable;
  brain_item_passages: BrainItemPassagesTable;
  brain_links: BrainLinksTable;
  brain_events: BrainEventsTable;
}

export interface BrainMoveRef {
  kind: "artifact" | "capture" | "entity";
  id: string;
  path: string;
  source_id: string | null;
  identity: string;
}
