import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';

/** Bump generation (and the fingerprint label) whenever this DDL changes. */
export const STUDIO_ATTENTION_SCHEMA_REVISION = { generation: 2, fingerprint: 'studio-attention-v2' } as const;

/**
 * Attention shelves (Hamed 14:3x): the owner's snooze, settle and Archive state per chat, terminal and agent, and
 * the before-state of recent changes for undo. `owner` is the Clerk user id the platform resolved from the session;
 * `item_key` is `attentionItemKey(item)`. A missing row is the default state (nothing snoozed, settled or archived).
 * Rows are never deleted by undo, so revisions only grow and a stale undo cannot match a recreated row.
 */
export async function migrateStudioAttention(db: PlatformMigrationExecutor): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS studio_attention_items (
    owner TEXT NOT NULL,
    item_key TEXT NOT NULL CHECK (char_length(item_key) <= 600),
    item JSONB NOT NULL CHECK (octet_length(item::text) <= 2048),
    snoozed_at TIMESTAMPTZ,
    snoozed_until TIMESTAMPTZ,
    snooze_until_reply BOOLEAN NOT NULL DEFAULT false,
    settled_at TIMESTAMPTZ,
    settle_reason TEXT CHECK (settle_reason IN ('visit', 'pr-merged', 'idle', 'manual')),
    archived_at TIMESTAMPTZ,
    scopes TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(scopes) <= 4),
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (owner, item_key)
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS studio_attention_items_settled
    ON studio_attention_items (owner, settled_at DESC, item_key DESC)
    WHERE settled_at IS NOT NULL AND archived_at IS NULL`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS studio_attention_items_archived
    ON studio_attention_items (owner, archived_at DESC, item_key DESC)
    WHERE archived_at IS NOT NULL`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS studio_attention_items_snoozed
    ON studio_attention_items (owner, snooze_until_reply, snoozed_until, item_key)
    WHERE snoozed_at IS NOT NULL AND archived_at IS NULL`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS studio_attention_events (
    id UUID PRIMARY KEY,
    owner TEXT NOT NULL,
    item_key TEXT NOT NULL CHECK (char_length(item_key) <= 600),
    before JSONB CHECK (before IS NULL OR octet_length(before::text) <= 4096),
    after_revision INTEGER NOT NULL CHECK (after_revision > 0),
    created_at TIMESTAMPTZ NOT NULL
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS studio_attention_events_owner_created
    ON studio_attention_events (owner, created_at DESC, id)`.execute(db);
  // Gen 2 (WS-15): the retention sweep for idle owners scans by age across owners.
  await sql`CREATE INDEX IF NOT EXISTS studio_attention_events_created
    ON studio_attention_events (created_at)`.execute(db);
}
