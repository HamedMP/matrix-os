import { sql, type ColumnType, type Generated, type Kysely, type Transaction } from "kysely";
import { migrateDiscoveryCoreV1 } from "./migrations/v1-core.js";
import { migrateDiscoveryInterviewsV2 } from "./migrations/v2-interviews.js";
import { migrateDiscoverySessionsV3 } from "./migrations/v3-sessions.js";
import { migrateDiscoveryAnalysisV4 } from "./migrations/v4-analysis.js";
import { migrateDiscoveryPrivacyV5 } from "./migrations/v5-privacy.js";
import { migrateDiscoveryQuestionnairesV6 } from "./migrations/v6-questionnaires.js";
import { migrateDiscoveryIdeasV7 } from "./migrations/v7-ideas.js";
import { migrateDiscoveryProjectsV8 } from "./migrations/v8-projects.js";
import { migrateDiscoveryAdoptionV9 } from "./migrations/v9-adoption.js";
import { migrateDiscoveryReportsV10 } from "./migrations/v10-reports.js";
import { migrateDiscoveryInterviewPublishedCheckV11 } from "./migrations/v11-interview-published-check.js";
import { migrateDiscoveryEventsTxV12 } from "./migrations/v12-events-tx.js";
import { migrateDiscoveryQuestionnairePeopleV13 } from "./migrations/v13-questionnaire-people.js";
import { migrateDiscoveryEventsCursorV14 } from "./migrations/v14-events-cursor.js";

type Timestamp = ColumnType<Date, Date | string, Date | string>;
type Json<T> = ColumnType<T, string, string>;

export interface DiscoveryProgrammesTable {
  id: string;
  owner_id: string;
  title: string;
  purpose: string;
  teams: Json<string[]>;
  weeks: number;
  status: "active" | "archived";
  host_kind: "org_computer" | "creator_computer";
  host_label: string;
  created_by: string;
  revision: ColumnType<string | number, number, number>;
  started_at: Timestamp;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface DiscoveryProgrammeRabbitsTable {
  programme_id: string;
  role: "interviewer" | "analyst" | "writer";
  name: string;
  rabbit_id: string | null;
  draft_id: string | null;
  hatch: "builtin" | "pending" | "hatched" | "failed";
  status: "idle" | "working" | "needs_you";
  activity_text: string | null;
  activity_at: Timestamp | null;
  updated_at: Timestamp;
}

export interface DiscoveryParticipantsTable {
  id: string;
  programme_id: string;
  kind: "member" | "external";
  actor_id: string | null;
  email_hmac: string | null;
  email_enc: string | null;
  display_name: string;
  role_label: string;
  team_label: string;
  labels_revision: ColumnType<string | number, number | undefined, number>;
  created_at: Timestamp;
}

export interface DiscoveryEventsTable {
  seq: Generated<string>;
  programme_id: string;
  type: string;
  payload: Json<Record<string, unknown>>;
  at: Timestamp;
  tx: Generated<string>;
  cursor_seq: ColumnType<string | null, never, never>;
}

export interface DiscoveryEventWatermarksTable {
  programme_id: string;
  pruned_through: ColumnType<string, number, number>;
}

export interface DiscoverySettingsTable {
  id: number;
  owner_id: string;
  value: Json<Record<string, unknown>>;
  revision: ColumnType<string | number, number, number>;
  updated_at: Timestamp;
}

export interface DiscoveryInterviewsTable {
  id: string;
  programme_id: string;
  status: "draft" | "published" | "archived";
  revision: ColumnType<string | number, number, number>;
  draft: Json<Record<string, unknown>>;
  created_by: string;
  created_at: Timestamp;
  updated_at: Timestamp;
  published_at: Timestamp | null;
}

export interface DiscoveryInvitationsTable {
  id: string;
  programme_id: string;
  interview_id: string;
  participant_id: string;
  status: "invited" | "in_progress" | "done" | "declined" | "abandoned" | "expired";
  progress: string | null;
  message: string;
  remind_count: ColumnType<number, number | undefined, number>;
  last_reminded_at: Timestamp | null;
  reminder_claimed_at: Timestamp | null;
  invited_at: Timestamp;
  due_at: ColumnType<Date | string | null, string | null, string | null>;
  updated_at: Timestamp;
}

export interface DiscoverySessionsTable {
  id: string;
  programme_id: string;
  interview_id: string;
  invitation_id: string;
  participant_id: string;
  state: "pending" | "consented" | "active" | "paused" | "ended" | "shared" | "declined" | "abandoned" | "failed" | "deleted";
  mode: "text" | "voice";
  max_minutes: number;
  question_index: number;
  revision: ColumnType<string | number, number, number>;
  show_name: boolean;
  keep_audio: boolean;
  started_at: Timestamp | null;
  last_active_at: Timestamp | null;
  ended_at: Timestamp | null;
  shared_at: Timestamp | null;
  resume_expires_at: Timestamp | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface DiscoverySegmentsTable {
  session_id: string;
  seq: number;
  speaker: "interviewer" | "respondent";
  text: string;
  topic_id: string | null;
  edited: boolean;
  at: Timestamp;
}

export interface DiscoveryConsentsTable {
  id: Generated<string>;
  programme_id: string;
  participant_id: string;
  subject: string;
  decision: "agreed" | "declined" | "withdrawn";
  policy_version: string;
  text_sha256: string;
  channel: "matrix" | "public_link" | "email";
  at: Timestamp;
}

export interface DiscoveryJobsTable {
  id: string;
  programme_id: string;
  kind: "analyze_session";
  target: string;
  status: "queued" | "running" | "waiting" | "needs_credit" | "done" | "failed";
  attempts: number;
  run_after: Timestamp;
  lease_until: Timestamp | null;
  error_code: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface DiscoverySessionAnalysesTable {
  session_id: string;
  programme_id: string;
  interview_id: string;
  analysis: Json<Record<string, unknown>>;
  created_at: Timestamp;
}

export interface DiscoveryFindingsTable {
  id: string;
  programme_id: string;
  interview_id: string;
  key: string;
  kind: "step" | "exception" | "tool" | "wait" | "unwritten_rule" | "opinion";
  statement: string;
  importance: "key" | "supporting";
  status: "supported" | "disputed" | "confirmed" | "dropped";
  mention_count: number;
  revision: ColumnType<string | number, number | undefined, number>;
  updated_at: Timestamp;
}

export interface DiscoveryEvidenceTable {
  finding_id: string;
  session_id: string;
  segment_seq: number;
  quote: string;
}

export interface DiscoveryNameRevealsTable {
  id: string;
  programme_id: string;
  finding_key: string;
  interview_id: string;
  participant_id: string;
  reason: string;
  status: "asked" | "revealed" | "declined";
  asked_by: string;
  asked_at: Timestamp;
  decided_at: Timestamp | null;
  expires_at: Timestamp;
  revision: ColumnType<string | number, number | undefined, number>;
}

export interface DiscoveryQuestionnairesTable {
  id: string;
  programme_id: string;
  status: "draft" | "published" | "closed";
  revision: ColumnType<string | number, number, number>;
  draft: Json<Record<string, unknown>>;
  created_by: string;
  created_at: Timestamp;
  updated_at: Timestamp;
  published_at: Timestamp | null;
}

export interface DiscoveryQuestionnaireResponsesTable {
  id: string;
  questionnaire_id: string;
  programme_id: string;
  participant_id: string;
  submitted_at: Timestamp | null;
  show_name: ColumnType<boolean, boolean | undefined, boolean>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface DiscoveryQuestionnaireInvitationsTable {
  id: string;
  programme_id: string;
  questionnaire_id: string;
  participant_id: string;
  message: string;
  remind_count: ColumnType<number, number | undefined, number>;
  last_reminded_at: Timestamp | null;
  invited_at: Timestamp;
  updated_at: Timestamp;
}

export interface DiscoveryQuestionnaireAnswersTable {
  response_id: string;
  question_id: string;
  answer: Json<Record<string, unknown>>;
  updated_at: Timestamp;
}

export interface DiscoveryIdeasTable {
  id: string;
  programme_id: string;
  status: "open" | "in_review" | "project" | "declined";
  decline_reason: string | null;
  found_by_kind: "rabbit" | "person";
  found_by_name: string;
  input: Json<Record<string, unknown>>;
  revision: ColumnType<string | number, number, number>;
  created_by: string;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface DiscoveryProjectsTable {
  idea_id: string;
  programme_id: string;
  stage: "discovery" | "evaluation" | "pilot" | "deployment" | "monitoring";
  revision: ColumnType<string | number, number, number>;
  updated_at: Timestamp;
}

export interface DiscoveryAssessmentsTable {
  programme_id: string;
  answers: Json<Record<string, unknown>>;
  revision: ColumnType<string | number, number, number>;
  finished_at: Timestamp | null;
  updated_at: Timestamp;
}

export interface DiscoveryMaturitySnapshotsTable {
  id: Generated<string>;
  programme_id: string;
  scores: Json<Record<string, unknown>>;
  overall: ColumnType<string | number, number, number>;
  level: number;
  at: Timestamp;
}

export interface DiscoveryPlaybookProgressTable {
  programme_id: string;
  playbook_id: string;
  item_key: string;
  done_at: Timestamp;
}

export interface DiscoveryReportsTable {
  programme_id: string;
  version: number;
  snapshot: Json<Record<string, unknown>>;
  participants: number;
  created_by: string;
  created_at: Timestamp;
}

export interface DiscoverySchemaMigrationsTable {
  version: number;
  applied_at: Timestamp;
}

export interface DiscoveryDatabase {
  discovery_schema_migrations: DiscoverySchemaMigrationsTable;
  discovery_programmes: DiscoveryProgrammesTable;
  discovery_programme_rabbits: DiscoveryProgrammeRabbitsTable;
  discovery_participants: DiscoveryParticipantsTable;
  discovery_events: DiscoveryEventsTable;
  discovery_event_watermarks: DiscoveryEventWatermarksTable;
  discovery_settings: DiscoverySettingsTable;
  discovery_interviews: DiscoveryInterviewsTable;
  discovery_invitations: DiscoveryInvitationsTable;
  discovery_interview_sessions: DiscoverySessionsTable;
  discovery_transcript_segments: DiscoverySegmentsTable;
  discovery_consents: DiscoveryConsentsTable;
  discovery_jobs: DiscoveryJobsTable;
  discovery_session_analyses: DiscoverySessionAnalysesTable;
  discovery_findings: DiscoveryFindingsTable;
  discovery_evidence: DiscoveryEvidenceTable;
  discovery_name_reveals: DiscoveryNameRevealsTable;
  discovery_questionnaires: DiscoveryQuestionnairesTable;
  discovery_questionnaire_responses: DiscoveryQuestionnaireResponsesTable;
  discovery_questionnaire_answers: DiscoveryQuestionnaireAnswersTable;
  discovery_questionnaire_invitations: DiscoveryQuestionnaireInvitationsTable;
  discovery_ideas: DiscoveryIdeasTable;
  discovery_projects: DiscoveryProjectsTable;
  discovery_assessments: DiscoveryAssessmentsTable;
  discovery_maturity_snapshots: DiscoveryMaturitySnapshotsTable;
  discovery_playbook_progress: DiscoveryPlaybookProgressTable;
  discovery_reports: DiscoveryReportsTable;
}

export type DiscoveryDb = Kysely<DiscoveryDatabase>;
export type DiscoveryTrx = Transaction<DiscoveryDatabase>;

export interface DiscoveryMigration {
  version: number;
  up(trx: DiscoveryTrx): Promise<void>;
}

/** Ordered, append-only. A new version is a new entry; shipped versions never change. */
export const DISCOVERY_MIGRATIONS: readonly DiscoveryMigration[] = [
  { version: 1, up: migrateDiscoveryCoreV1 },
  { version: 2, up: migrateDiscoveryInterviewsV2 },
  { version: 3, up: migrateDiscoverySessionsV3 },
  { version: 4, up: migrateDiscoveryAnalysisV4 },
  { version: 5, up: migrateDiscoveryPrivacyV5 },
  { version: 6, up: migrateDiscoveryQuestionnairesV6 },
  { version: 7, up: migrateDiscoveryIdeasV7 },
  { version: 8, up: migrateDiscoveryProjectsV8 },
  { version: 9, up: migrateDiscoveryAdoptionV9 },
  { version: 10, up: migrateDiscoveryReportsV10 },
  { version: 11, up: migrateDiscoveryInterviewPublishedCheckV11 },
  { version: 12, up: migrateDiscoveryEventsTxV12 },
  { version: 13, up: migrateDiscoveryQuestionnairePeopleV13 },
  { version: 14, up: migrateDiscoveryEventsCursorV14 },
];

/**
 * Runs each pending version in its own transaction and records it. A
 * transaction-scoped advisory lock serialises concurrent starters, so two
 * gateways booting against one database apply each version once.
 */
export async function runDiscoveryMigrations(db: DiscoveryDb, migrations: readonly DiscoveryMigration[] = DISCOVERY_MIGRATIONS): Promise<number[]> {
  // The ledger table is created under the same lock as the migrations, so two gateways
  // starting on a fresh database cannot race on its creation.
  await db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('discovery_schema_migrations'))`.execute(trx);
    await sql`
      CREATE TABLE IF NOT EXISTS discovery_schema_migrations (
        version INTEGER PRIMARY KEY CHECK (version > 0),
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(trx);
  });
  const applied: number[] = [];
  for (const migration of migrations) {
    const ran = await db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext('discovery_schema_migrations'))`.execute(trx);
      const existing = await trx.selectFrom("discovery_schema_migrations").select("version").where("version", "=", migration.version).executeTakeFirst();
      if (existing) return false;
      await migration.up(trx);
      await trx.insertInto("discovery_schema_migrations").values({ version: migration.version, applied_at: new Date() }).execute();
      return true;
    });
    if (ran) applied.push(migration.version);
  }
  return applied;
}
