import { sql, type RawBuilder } from 'kysely';
import type { PlatformDB } from '../db.js';
import { CLAIMED_HOLD_RESERVE_MS } from './hold-timing.js';
import { MAX_HOLD_REVISION } from './hold-release.js';

type ReservationInput = { clerkUserId: string; regionId: string; at: Date };
export type ReservationState = 'live' | 'none' | 'invalid';
export type ReservationRedemption = 'redeemed' | 'none' | 'invalid';

function eligibleAt(at: RawBuilder<Date>) {
  return sql<boolean>`h.released_at IS NULL AND CASE WHEN h.claimed_at IS NULL
    THEN h.expires_at > ${at}
    ELSE h.claimed_at + make_interval(secs => ${CLAIMED_HOLD_RESERVE_MS / 1000}) > ${at} END`;
}

async function findReservation(db: PlatformDB, input: ReservationInput, lockInvite: boolean) {
  const at = lockInvite ? sql<Date>`clock_timestamp()` : sql<Date>`${input.at.toISOString()}::timestamptz`;
  const { rows } = await sql<{ growth_invite_id: string | null; hold_id: string | null; region_id: string | null }>`
    SELECT i.growth_invite_id, bound.id AS hold_id, bound.region_id
    FROM free_tier_invites i
    LEFT JOIN LATERAL (
      SELECT h.id, h.region_id FROM growth_waitlist_holds h
      WHERE i.consumed_at IS NULL AND h.clerk_user_id = i.clerk_user_id
        AND h.growth_invite_id IS NOT DISTINCT FROM i.growth_invite_id
        AND (i.growth_invite_id IS NOT NULL OR i.created_at <= h.created_at) AND ${eligibleAt(at)}
      ORDER BY (h.region_id = ${input.regionId}) DESC, h.created_at DESC, h.id LIMIT 1
    ) bound ON TRUE
    WHERE i.clerk_user_id = ${input.clerkUserId}
    ${lockInvite ? sql`FOR UPDATE OF i` : sql``}
  `.execute(db.executor);
  const invite = rows[0];
  if (invite?.hold_id && invite.region_id === input.regionId) return { state: 'live' as const, holdId: invite.hold_id };
  return { state: invite?.hold_id || invite?.growth_invite_id ? 'invalid' as const : 'none' as const };
}

export async function readReservation(db: PlatformDB, input: ReservationInput): Promise<ReservationState> {
  return (await findReservation(db, input, false)).state;
}

/** Called under the owner's admission and capacity locks, in the entitlement write transaction. */
export async function redeemReservation(trx: PlatformDB, input: ReservationInput): Promise<ReservationRedemption> {
  if (!trx.executor.isTransaction) throw new Error('Free reservation redemption requires an admission transaction');
  const reservation = await findReservation(trx, input, true);
  if (reservation.state !== 'live') return reservation.state;

  // A concurrent row lock can outlast the deadline. Acquire it before starting the timed update.
  await trx.executor.selectFrom('growth_waitlist_holds').select('id').where('id', '=', reservation.holdId)
    .forUpdate().executeTakeFirst();
  // A prior explicit claim keeps its original deadline. Ordinary admission claims the hold here.
  const now = sql<Date>`statement_timestamp()`;
  const { rows } = await sql<{ entry_id: string; claimed_at: Date }>`
    UPDATE growth_waitlist_holds h
    SET claimed_at = COALESCE(h.claimed_at, ${now}),
        revision = CASE WHEN h.claimed_at IS NULL THEN LEAST(h.revision + 1, ${MAX_HOLD_REVISION}) ELSE h.revision END
    WHERE h.id = ${reservation.holdId} AND ${eligibleAt(now)}
    RETURNING h.entry_id, h.claimed_at
  `.execute(trx.executor);
  const claimed = rows[0];
  if (!claimed) return 'invalid';

  await trx.executor.updateTable('growth_waitlist_entries')
    .set({ status: 'claimed', claimed_at: claimed.claimed_at.toISOString(), updated_at: sql`clock_timestamp()` })
    .where('id', '=', claimed.entry_id).where('clerk_user_id', '=', input.clerkUserId)
    .where('region_id', '=', input.regionId).where('status', 'in', ['invited', 'claimed'])
    .returning('id').executeTakeFirstOrThrow();
  await trx.executor.updateTable('free_tier_invites')
    .set({ consumed_at: sql`clock_timestamp()` })
    .where('clerk_user_id', '=', input.clerkUserId).where('consumed_at', 'is', null)
    .returning('clerk_user_id').executeTakeFirstOrThrow();
  return 'redeemed';
}
