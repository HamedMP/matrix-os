import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';

async function exists(db: PlatformDB, table: string): Promise<boolean> {
  const row = await sql<{ present: boolean }>`SELECT to_regclass(${table}) IS NOT NULL AS present`.execute(db.executor);
  return Boolean(row.rows[0]?.present);
}

/**
 * Spec 2795 account deletion: erase the owner's Telegram link, challenges and queued jobs (payloads are
 * encrypted text) and their rabbit preferences. Shares the Telegram repository's advisory lock so a link
 * cannot complete between locating the sender and removing its jobs.
 */
export async function eraseMessagingV2Owner(db: PlatformDB, owner: string): Promise<void> {
  if (await exists(db, 'telegram_connections')) {
    await db.transaction(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(5460002)`.execute(trx.executor);
      await sql`DELETE FROM telegram_jobs WHERE sender IN (SELECT telegram_user_id FROM telegram_connections WHERE owner=${owner})
        OR sender IN (SELECT telegram_user_id FROM telegram_link_challenges WHERE owner=${owner} AND telegram_user_id IS NOT NULL)`.execute(trx.executor);
      await sql`DELETE FROM telegram_link_challenges WHERE owner=${owner}`.execute(trx.executor);
      await sql`DELETE FROM telegram_connections WHERE owner=${owner}`.execute(trx.executor);
    });
  }
  if (await exists(db, 'messaging_rabbit_preferences')) {
    await sql`DELETE FROM messaging_rabbit_preferences WHERE owner=${owner}`.execute(db.executor);
  }
}
