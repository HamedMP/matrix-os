import { sql, type Generated } from 'kysely';
import type { PlatformMigrationExecutor } from '../migration-types.js';

/**
 * Spec 2711 (ENG-700): Onboarding Guardian state, kept beside the onboarding
 * journey. The journey phases stay in onboarding_journey_events; these tables
 * hold only Guardian bookkeeping (window, limits, mute, incidents, messages).
 * Timestamps are ISO-8601 TEXT, matching the onboarding tables.
 */
export async function migrateOnboardingGuardian(db: PlatformMigrationExecutor): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS onboarding_guardian_state (
      clerk_user_id TEXT PRIMARY KEY,
      handle TEXT,
      window_started_at TEXT NOT NULL,
      window_ends_at TEXT NOT NULL,
      phase_entered_at TEXT NOT NULL,
      stalled_since TEXT,
      last_error_at TEXT,
      error_count INTEGER NOT NULL DEFAULT 0,
      muted BOOLEAN NOT NULL DEFAULT false,
      messages_today INTEGER NOT NULL DEFAULT 0
        CONSTRAINT onboarding_guardian_state_messages_today_check CHECK (messages_today >= 0 AND messages_today <= 3),
      messages_day TEXT NOT NULL,
      last_message_at TEXT,
      first_chat_ok_at TEXT
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_guardian_state_window_ends ON onboarding_guardian_state(window_ends_at)`.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS onboarding_stall_rules (
      phase TEXT PRIMARY KEY,
      max_duration_seconds INTEGER NOT NULL
        CONSTRAINT onboarding_stall_rules_duration_check CHECK (max_duration_seconds > 0),
      severity TEXT NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT true
    )
  `.execute(db);
  // A table seeded by an earlier build predates `enabled`. Adding it is when
  // ready_without_chat is switched off once; later runs keep operator changes.
  const enabledColumn = await sql<{ present: boolean }>`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'onboarding_stall_rules' AND column_name = 'enabled'
    ) AS present
  `.execute(db);
  const addingEnabled = enabledColumn.rows[0]?.present !== true;
  await sql`ALTER TABLE onboarding_stall_rules ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT true`.execute(db);
  // ready_without_chat stays off until the fleet runs a gateway that reports
  // first chats (ruling R38); see "Enabling ready_without_chat" in docs/dev/onboarding-guardian.md.
  await sql`
    INSERT INTO onboarding_stall_rules (phase, max_duration_seconds, severity, enabled) VALUES
      ('payment_settling', 600, 'warning', true),
      ('provisioning', 900, 'warning', true),
      ('first_run', 1800, 'warning', true),
      ('ready_without_chat', 86400, 'info', false)
    ON CONFLICT (phase) DO NOTHING
  `.execute(db);
  if (addingEnabled) {
    await sql`UPDATE onboarding_stall_rules SET enabled = false WHERE phase = 'ready_without_chat'`.execute(db);
  }

  await sql`
    CREATE TABLE IF NOT EXISTS onboarding_guardian_incidents (
      id TEXT PRIMARY KEY,
      seq BIGSERIAL NOT NULL CONSTRAINT onboarding_guardian_incidents_seq_key UNIQUE,
      insert_xid XID8 NOT NULL DEFAULT pg_current_xact_id(),
      clerk_user_id TEXT NOT NULL,
      handle TEXT,
      source TEXT NOT NULL,
      rule_id TEXT NOT NULL,
      error_class TEXT NOT NULL,
      phase TEXT,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      dedup_key TEXT NOT NULL CONSTRAINT onboarding_guardian_incidents_dedup_key_key UNIQUE,
      received_at TEXT NOT NULL
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_guardian_incidents_clerk ON onboarding_guardian_incidents(clerk_user_id)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_guardian_incidents_received ON onboarding_guardian_incidents(received_at)`.execute(db);
  // Incident paging order: writer transaction ID, then sequence. See listGuardianIncidentsAfter.
  await sql`CREATE INDEX IF NOT EXISTS idx_guardian_incidents_cursor ON onboarding_guardian_incidents(insert_xid, seq)`.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS onboarding_guardian_messages (
      id TEXT PRIMARY KEY,
      clerk_user_id TEXT NOT NULL,
      incident_id TEXT NOT NULL CONSTRAINT onboarding_guardian_messages_incident_key UNIQUE,
      surface TEXT NOT NULL
        CONSTRAINT onboarding_guardian_messages_surface_check CHECK (surface IN ('pre_vps', 'vps')),
      text TEXT NOT NULL
        CONSTRAINT onboarding_guardian_messages_text_check CHECK (char_length(text) BETWEEN 1 AND 600),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      dismissed_at TEXT,
      delivered_at TEXT
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_guardian_messages_clerk_created ON onboarding_guardian_messages(clerk_user_id, created_at)`.execute(db);
}

export interface OnboardingGuardianStateTable {
  clerk_user_id: string;
  handle: string | null;
  window_started_at: string;
  window_ends_at: string;
  phase_entered_at: string;
  stalled_since: string | null;
  last_error_at: string | null;
  error_count: Generated<number>;
  muted: Generated<boolean>;
  messages_today: Generated<number>;
  messages_day: string;
  last_message_at: string | null;
  first_chat_ok_at: string | null;
}

export interface OnboardingStallRulesTable {
  phase: string;
  max_duration_seconds: number;
  severity: string;
  enabled: Generated<boolean>;
}

export interface OnboardingGuardianIncidentsTable {
  id: string;
  seq: Generated<string>;
  insert_xid: Generated<string>;
  clerk_user_id: string;
  handle: string | null;
  source: string;
  rule_id: string;
  error_class: string;
  phase: string | null;
  payload: Generated<Record<string, unknown>>;
  dedup_key: string;
  received_at: string;
}

export interface OnboardingGuardianMessagesTable {
  id: string;
  clerk_user_id: string;
  incident_id: string;
  surface: 'pre_vps' | 'vps';
  text: string;
  created_at: string;
  expires_at: string;
  dismissed_at: string | null;
  delivered_at: string | null;
}
