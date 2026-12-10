import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';

async function exists(db: PlatformDB, table: string): Promise<boolean> {
  const row = await sql<{ present: boolean }>`SELECT to_regclass(${table}) IS NOT NULL AS present`.execute(db.executor);
  return Boolean(row.rows[0]?.present);
}

/**
 * Spec 2795 account deletion: erase the owner's Telegram link, challenges and queued jobs (payloads are
 * encrypted text), rabbit preferences, queued pings and approval links. Shares the Telegram repository's advisory lock so a link
 * cannot complete between locating the sender and removing its jobs.
 */
export async function eraseMessagingV2Owner(db: PlatformDB, owner: string): Promise<void> {
  const telegram = await exists(db, 'telegram_connections');
  const owned: string[] = [];
  for (const table of ['messaging_rabbit_preferences', 'messaging_rabbit_outbox', 'messaging_approval_links']) {
    if (await exists(db, table)) owned.push(table);
  }
  // One transaction: the owner's messaging data is erased completely or not at all.
  await db.transaction(async (trx) => {
    if (telegram) {
      await sql`SELECT pg_advisory_xact_lock(5460002)`.execute(trx.executor);
      // Only the owner's own linked sender: a challenge's sender may now belong to someone else.
      await sql`DELETE FROM telegram_jobs WHERE sender IN (SELECT telegram_user_id FROM telegram_connections WHERE owner=${owner})`.execute(trx.executor);
      await sql`DELETE FROM telegram_link_challenges WHERE owner=${owner}`.execute(trx.executor);
      await sql`DELETE FROM telegram_connections WHERE owner=${owner}`.execute(trx.executor);
    }
    for (const table of owned) await sql`DELETE FROM ${sql.table(table)} WHERE owner=${owner}`.execute(trx.executor);
  });
}
