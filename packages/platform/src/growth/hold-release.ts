import { sql, type RawBuilder } from 'kysely';
import type { PlatformDB } from '../db.js';

export const MAX_HOLD_REVISION = 1_000_000;

/** The owner and capacity locks are held. Expiring the entry preserves its place for rejoin. */
export async function releaseHold(trx: PlatformDB, eligible: RawBuilder<boolean>, at: Date) {
  const atIso = at.toISOString();
  const hold = await trx.executor.updateTable('growth_waitlist_holds')
    .set({ released_at: atIso, revision: sql<number>`LEAST(revision + 1, ${MAX_HOLD_REVISION})` })
    .where(eligible)
    .returning(['id', 'entry_id', 'clerk_user_id', 'region_id', 'growth_invite_id', 'claimed_at']).executeTakeFirst();
  if (!hold) return undefined;
  const entry = await trx.executor.updateTable('growth_waitlist_entries')
    .set({ status: 'expired', updated_at: atIso })
    .where('id', '=', hold.entry_id).where('status', '=', hold.claimed_at ? 'claimed' : 'invited')
    .returning('seq').executeTakeFirst();
  if (entry) {
    await trx.executor.insertInto('growth_waitlist_rejoin_positions')
      .values({ clerk_user_id: hold.clerk_user_id, region_id: hold.region_id, seq: String(entry.seq) })
      .onConflict((oc) => oc.columns(['clerk_user_id', 'region_id']).doUpdateSet({
        seq: sql<string>`GREATEST(growth_waitlist_rejoin_positions.seq, excluded.seq)`,
      })).execute();
  }
  if (hold.growth_invite_id) {
    await trx.executor.deleteFrom('free_tier_invites')
      .where('clerk_user_id', '=', hold.clerk_user_id)
      .where('growth_invite_id', '=', hold.growth_invite_id)
      .where('consumed_at', 'is', null)
      .where((eb) => eb.not(eb.exists(eb.selectFrom('growth_waitlist_holds').select('id')
        .whereRef('growth_waitlist_holds.growth_invite_id', '=', 'free_tier_invites.growth_invite_id')
        .where('released_at', 'is', null))))
      .execute();
  }
  return hold;
}

/** Retire all holds backed by the removed operator grant under its owner and capacity locks. */
export async function releaseStaffInviteHolds(trx: PlatformDB, clerkUserId: string, at: Date): Promise<void> {
  return releaseInviteHolds(trx, clerkUserId, null, at);
}

/** Release only the generation read from the locked, unconsumed grant. Null identifies a staff grant. */
export async function releaseInviteHolds(trx: PlatformDB, clerkUserId: string, generation: string | null, at: Date): Promise<void> {
  if (!trx.executor.isTransaction) throw new Error('Invite removal requires an admission transaction');
  const matchesGrant = generation === null ? sql`growth_invite_id IS NULL` : sql`growth_invite_id = ${generation}`;
  const eligible = sql<boolean>`clerk_user_id = ${clerkUserId} AND ${matchesGrant} AND released_at IS NULL`;
  const batchSize = 64;
  let holds;
  do {
    holds = await trx.executor.selectFrom('growth_waitlist_holds').select('id')
      .where(eligible).orderBy('id').limit(batchSize).execute();
    for (const hold of holds) await releaseHold(trx, sql<boolean>`id = ${hold.id} AND ${eligible}`, at);
  } while (holds.length === batchSize);
}
