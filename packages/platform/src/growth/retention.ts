import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';

const DAY_MS = 86_400_000;
const RETENTION_BATCH_SIZE = 500;

/** Prunes terminal waitlist data in bounded batches. Queue positions live on the entries. */
export async function pruneWaitlistHistory(db: PlatformDB, at: Date): Promise<void> {
  const mailCutoff = new Date(at.getTime() - 30 * DAY_MS).toISOString();
  const holdCutoff = new Date(at.getTime() - 90 * DAY_MS).toISOString();
  await db.transaction(async (trx) => {
    await sql`
      DELETE FROM growth_outbox WHERE id IN (
        SELECT id FROM growth_outbox
        WHERE COALESCE(sent_at, failed_at) < ${mailCutoff}::timestamptz
        ORDER BY COALESCE(sent_at, failed_at), id
        LIMIT ${RETENTION_BATCH_SIZE} FOR UPDATE SKIP LOCKED
      )
    `.execute(trx.executor);

    // Keep holds whose release still needs reconciliation. A recent delivery outcome
    // also keeps its hold until the 30-day window ends, because the FK cascades.
    await sql`
      DELETE FROM growth_waitlist_holds WHERE id IN (
        SELECT h.id FROM growth_waitlist_holds h
        WHERE (
          h.released_at < ${holdCutoff}::timestamptz
          OR (h.released_at IS NULL AND h.claimed_at IS NOT NULL AND h.expires_at < ${holdCutoff}::timestamptz
            AND EXISTS (SELECT 1 FROM billing_entitlements e WHERE e.clerk_user_id = h.clerk_user_id AND e.source = 'free'))
        )
        AND NOT EXISTS (
          SELECT 1 FROM growth_outbox o WHERE o.hold_id = h.id AND (o.sent_at IS NOT NULL OR o.failed_at IS NOT NULL)
        )
        ORDER BY COALESCE(h.released_at, h.expires_at), h.id
        LIMIT ${RETENTION_BATCH_SIZE} FOR UPDATE SKIP LOCKED
      )
    `.execute(trx.executor);
  });
}
