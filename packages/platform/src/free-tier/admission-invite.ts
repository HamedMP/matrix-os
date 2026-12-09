import type { PlatformDB } from '../db.js';
import { redeemFreeTierInvite } from './invites.js';
import type { FreeCapacityPort } from './provision-free-runtime.js';

type AdmissionInvite = 'operator' | 'reserved' | 'none' | 'invalid';

/** Classify the exact pending invite for this runtime's configured region. */
export async function readAdmissionInvite(db: PlatformDB, clerkUserId: string, at: Date, capacity?: FreeCapacityPort): Promise<AdmissionInvite> {
  const pending = await db.executor.selectFrom('free_tier_invites').select('growth_invite_id')
    .where('clerk_user_id', '=', clerkUserId).where('consumed_at', 'is', null).executeTakeFirst();
  if (!pending) return 'none';
  const reservation = await capacity?.reservation(db, { clerkUserId, at });
  if (reservation === 'live') return 'reserved';
  if (reservation === 'invalid' || pending.growth_invite_id !== null) return 'invalid';
  return 'operator';
}

/** Called under the admission locks, after every capacity and account check. */
export async function consumeAdmissionInvite(
  trx: PlatformDB, clerkUserId: string, at: Date, invite: AdmissionInvite, inviteRequired: boolean, capacity?: FreeCapacityPort,
): Promise<boolean> {
  if (invite === 'reserved') return await capacity?.redeemReservation(trx, { clerkUserId, at }) === 'redeemed';
  if (invite === 'invalid') return false;
  if (!inviteRequired) return true;
  if (invite !== 'operator') return false;
  return await redeemFreeTierInvite(trx, clerkUserId, 'operator') === 'redeemed';
}
