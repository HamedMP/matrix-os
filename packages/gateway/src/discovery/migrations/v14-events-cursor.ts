import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/**
 * Codex P1-1 on stack #4173: events get their public position after commit (cursor_seq).
 * v1 now creates the column and its indexes; databases that ran the earlier v1 (dev builds)
 * get them here. Idempotent.
 */
export async function migrateDiscoveryEventsCursorV14(trx: DiscoveryTrx): Promise<void> {
  await sql`ALTER TABLE discovery_events ADD COLUMN IF NOT EXISTS cursor_seq BIGINT CHECK (cursor_seq IS NULL OR cursor_seq > 0)`.execute(trx);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_discovery_events_cursor ON discovery_events(programme_id, cursor_seq) WHERE cursor_seq IS NOT NULL`.execute(trx);
  await sql`CREATE INDEX IF NOT EXISTS idx_discovery_events_unnumbered ON discovery_events(programme_id, tx, seq) WHERE cursor_seq IS NULL`.execute(trx);
}
