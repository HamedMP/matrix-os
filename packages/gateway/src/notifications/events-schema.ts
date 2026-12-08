import { sql, type ColumnType, type Transaction } from "kysely";
import type { NotificationDatabase } from "./schema.js";

type Timestamp = ColumnType<Date, Date, Date>;
export type NotificationEventKind = "approval" | "question" | "reply_finished" | "run_failed";
export interface NotificationEventsTable {
  id: string; owner_id: string; dedupe_key: string;
  kind: NotificationEventKind;
  source: "canonical_chat" | "bot" | "coding_agent" | "agents";
  source_ref: string; chat_id: string | null; run_id: string | null; message_seq: number | null; thread_id: string | null;
  /** Spec 2782 INB-10: the agent inbox item behind an `agents` row (v11). */
  agent_item_id: ColumnType<string | null, string | null | undefined, string | null>;
  title: string; preview: string | null; urgency: "high" | "normal";
  state: "open" | "inline" | "delivered" | "sending" | "pushed" | "resolved" | "expired" | "suppressed" | "failed";
  phone_send_after: Timestamp | null;
  delivered_device: ColumnType<string | null, string | null | undefined, string | null>; evaluated_at: Timestamp | null; claimed_at: Timestamp | null;
  claim_token: string | null; push_attempts: number;
  expires_at: Timestamp; created_at: Timestamp; resolved_at: Timestamp | null;
}

export async function addCanonicalRunNotifications(trx: Transaction<NotificationDatabase>): Promise<void> {
  await sql`ALTER TABLE notification_events
    ADD COLUMN message_seq bigint CHECK (message_seq > 0),
    DROP CONSTRAINT notification_events_kind_check,
    ADD CONSTRAINT notification_events_kind_check CHECK (kind IN ('approval','question','reply_finished','run_failed')),
    DROP CONSTRAINT notification_events_urgency_check,
    ADD CONSTRAINT notification_events_urgency_check CHECK (urgency IN ('high','normal'))`.execute(trx);
  await sql`CREATE INDEX notification_events_active_chat ON notification_events(owner_id,chat_id)
    WHERE state IN ('open','sending','pushed')`.execute(trx);
  await sql`CREATE INDEX notification_events_active_expiry ON notification_events(owner_id,expires_at)
    WHERE state IN ('open','sending','pushed')`.execute(trx);
}

export async function addCodingAgentNotifications(trx: Transaction<NotificationDatabase>): Promise<void> {
  await sql`ALTER TABLE notification_events
    ADD COLUMN thread_id text CHECK (char_length(thread_id) <= 160),
    ALTER COLUMN chat_id DROP NOT NULL,
    DROP CONSTRAINT notification_events_source_check,
    ADD CONSTRAINT notification_events_source_check CHECK (source IN ('canonical_chat','bot','coding_agent')),
    ADD CONSTRAINT notification_events_target_check CHECK (
      (source='coding_agent' AND thread_id IS NOT NULL AND chat_id IS NULL)
      OR (source!='coding_agent' AND thread_id IS NULL AND chat_id IS NOT NULL)
    )`.execute(trx);
  await sql`CREATE INDEX notification_events_active_thread ON notification_events(owner_id,thread_id)
    WHERE state IN ('open','sending','pushed') AND source='coding_agent'`.execute(trx);
}
/**
 * v11 (WS-4, spec 2782 INB-10): agent inbox items push through the same ledger.
 * Additive: rows from older bundles (no agent_item_id) stay valid.
 */
export async function addAgentNotifications(trx: Transaction<NotificationDatabase>): Promise<void> {
  await sql`ALTER TABLE notification_events
    ADD COLUMN agent_item_id uuid,
    DROP CONSTRAINT notification_events_source_check,
    ADD CONSTRAINT notification_events_source_check CHECK (source IN ('canonical_chat','bot','coding_agent','agents')),
    DROP CONSTRAINT notification_events_target_check,
    ADD CONSTRAINT notification_events_target_check CHECK (
      (source='coding_agent' AND thread_id IS NOT NULL AND chat_id IS NULL AND agent_item_id IS NULL)
      OR (source='agents' AND agent_item_id IS NOT NULL AND thread_id IS NULL AND chat_id IS NULL)
      OR (source NOT IN ('coding_agent','agents') AND thread_id IS NULL AND chat_id IS NOT NULL AND agent_item_id IS NULL)
    )`.execute(trx);
  await sql`CREATE INDEX notification_events_active_agent_item ON notification_events(owner_id,agent_item_id)
    WHERE state IN ('open','sending','pushed') AND source='agents'`.execute(trx);
}

export interface NotificationAttemptsTable {
  id: string; event_id: string; channel: "expo_push" | "electron" | "web" | "mobile_live"; device_id: string | null;
  outcome: "sent" | "failed" | "displayed" | "inline" | "unavailable" | "timeout"; created_at: Timestamp;
  dismiss_after: ColumnType<Date | null, Date | null | undefined, Date | null>;
  dismiss_claim_token: ColumnType<string | null, string | null | undefined, string | null>;
  dismiss_attempts: ColumnType<number, number | undefined, number>;
  dismissed_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
}

export async function createAttentionTables(trx: Transaction<NotificationDatabase>): Promise<void> {
  await sql`CREATE TABLE notification_events (
    id uuid PRIMARY KEY, owner_id text NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 128),
    dedupe_key text NOT NULL CHECK (char_length(dedupe_key) <= 512),
    kind text NOT NULL CHECK (kind IN ('approval','question')),
    source text NOT NULL CHECK (source IN ('canonical_chat','bot')),
    source_ref text NOT NULL CHECK (char_length(source_ref) <= 160),
    chat_id text NOT NULL, run_id text,
    title text NOT NULL CHECK (char_length(title) <= 80), preview text CHECK (char_length(preview) <= 180),
    urgency text NOT NULL CHECK (urgency = 'high'),
    state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','sending','pushed','resolved','expired','suppressed','failed')),
    phone_send_after timestamptz NOT NULL, evaluated_at timestamptz, claimed_at timestamptz, claim_token uuid,
    push_attempts smallint NOT NULL DEFAULT 0 CHECK (push_attempts BETWEEN 0 AND 3),
    expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL, resolved_at timestamptz,
    UNIQUE(owner_id,dedupe_key)
  )`.execute(trx);
  await sql`CREATE INDEX notification_events_due ON notification_events(owner_id,phone_send_after) WHERE state='open'`.execute(trx);
  await sql`CREATE INDEX notification_events_claimed ON notification_events(claimed_at) WHERE state='sending'`.execute(trx);
  await sql`CREATE TABLE notification_attempts (
    id uuid PRIMARY KEY, event_id uuid NOT NULL REFERENCES notification_events(id) ON DELETE CASCADE,
    channel text NOT NULL CHECK (channel='expo_push'), device_id text,
    outcome text NOT NULL CHECK (outcome IN ('sent','failed')), created_at timestamptz NOT NULL
  )`.execute(trx);
}

export async function addComputerNotificationDelivery(trx: Transaction<NotificationDatabase>): Promise<void> {
  await sql`ALTER TABLE notification_events
    ALTER COLUMN phone_send_after DROP NOT NULL,
    ADD COLUMN delivered_device text CHECK (char_length(delivered_device) <= 64),
    DROP CONSTRAINT notification_events_state_check,
    ADD CONSTRAINT notification_events_state_check CHECK (state IN ('open','inline','delivered','sending','pushed','resolved','expired','suppressed','failed'))`.execute(trx);
  await sql`ALTER TABLE notification_attempts
    DROP CONSTRAINT notification_attempts_channel_check,
    ADD CONSTRAINT notification_attempts_channel_check CHECK (channel IN ('expo_push','electron','web','mobile_live')),
    DROP CONSTRAINT notification_attempts_outcome_check,
    ADD CONSTRAINT notification_attempts_outcome_check CHECK (outcome IN ('sent','failed','displayed','inline','unavailable','timeout'))`.execute(trx);
  await sql`CREATE UNIQUE INDEX notification_attempts_banner_device ON notification_attempts(event_id,device_id)
    WHERE channel IN ('electron','web','mobile_live')`.execute(trx);
  await sql`CREATE INDEX notification_events_unevaluated ON notification_events(owner_id,created_at)
    WHERE state='open' AND evaluated_at IS NULL`.execute(trx);
  await sql`CREATE INDEX notification_events_computer_chat ON notification_events(owner_id,chat_id)
    WHERE state IN ('inline','delivered')`.execute(trx);
  await sql`CREATE INDEX notification_events_computer_due ON notification_events(owner_id,phone_send_after)
    WHERE state='delivered' AND phone_send_after IS NOT NULL`.execute(trx);
}
