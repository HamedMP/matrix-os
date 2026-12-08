import { GMAIL_GRANT_CAP } from '@matrix-os/contracts/growth';
import { sql } from 'kysely';
import { withAccountDeletionAdmission } from '../account-deletion/admission.js';
import type { PlatformDB } from '../db.js';

type GmailGrant = { granted: true } | { granted: false; reason: 'cap_reached' };

async function lockGmailCapacity(trx: PlatformDB): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended('matrix:growth:gmail-grants', 0))`.execute(trx.executor);
}

/** One public grant per owner. The deletion fence precedes the global cap lock. */
export async function acquireGmailGrant(db: PlatformDB, input: { clerkUserId: string; at: Date }): Promise<GmailGrant> {
  return withAccountDeletionAdmission(db, input.clerkUserId, async (trx) => {
    await lockGmailCapacity(trx);
    const existing = await trx.executor.selectFrom('growth_gmail_grants').select('clerk_user_id')
      .where('clerk_user_id', '=', input.clerkUserId).executeTakeFirst();
    if (existing) return { granted: true };
    const count = await trx.executor.selectFrom('growth_gmail_grants').select(sql<string>`count(*)`.as('total')).executeTakeFirstOrThrow();
    if (Number(count.total) >= GMAIL_GRANT_CAP) return { granted: false, reason: 'cap_reached' };
    await trx.executor.insertInto('growth_gmail_grants').values({
      clerk_user_id: input.clerkUserId, granted_at: input.at.toISOString(),
    }).onConflict(oc => oc.column('clerk_user_id').doNothing()).execute();
    return { granted: true };
  });
}

export async function releaseGmailGrant(db: PlatformDB, input: { clerkUserId: string }): Promise<void> {
  await db.transaction(async (trx) => {
    await lockGmailCapacity(trx);
    await trx.executor.deleteFrom('growth_gmail_grants').where('clerk_user_id', '=', input.clerkUserId).execute();
  });
}
