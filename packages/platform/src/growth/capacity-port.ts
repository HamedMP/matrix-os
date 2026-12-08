import { sql } from 'kysely';
import type { FreeRegionState } from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { freeOwnerAdmissionExists, countedFreeOwners } from '../free-tier/invites.js';
import { CLAIMED_HOLD_RESERVE_MS, HOLD_CLAIM_GRACE_MS } from './hold-timing.js';
import { toRegion, type FreeRegion } from './regions-repository.js';
import { releaseInviteHolds, releaseStaffInviteHolds } from './hold-release.js';
import { readReservation, redeemReservation, type ReservationRedemption, type ReservationState } from './reservation-redemption.js';

export { CLAIMED_HOLD_RESERVE_MS, HOLD_CLAIM_GRACE_MS };

/**
 * Region capacity for the free plan (spec 2793 R-WL-1, R-WL-5; interfaces.md
 * WS-15 ↔ WS-16). WS-15's free admission calls `FreeCapacityPort.admit` under
 * its capacity advisory lock (`provision-free-runtime.ts`), so the region cap
 * and the global ceiling are checked by the same serialized step.
 *
 * Only EU metal exists today (Q6), so every admitted free owner counts against
 * the default region. Ordinary admission counts every active reservation.
 * A matching reservation takes its promised place through transactional redemption.
 */
export interface FreeCapacityPort {
  releaseInviteHolds: typeof releaseInviteHolds;
  releaseStaffInviteHolds(trx: PlatformDB, clerkUserId: string, at: Date): Promise<void>;
  reservation(db: PlatformDB, input: { clerkUserId: string; at: Date }): Promise<ReservationState>;
  redeemReservation(trx: PlatformDB, input: { clerkUserId: string; at: Date }): Promise<ReservationRedemption>;
  /** Inside the admission transaction, after the capacity lock: 'busy' refuses the owner. */
  admit(trx: PlatformDB, input: { clerkUserId: string; at: Date }): Promise<'ok' | 'busy'>;
  /**
   * Projects ordinary room or an existing owner reservation for the Free offer.
   * Admission redeems a promised place under lock before writing the entitlement.
   */
  peek(db: PlatformDB, input: { clerkUserId: string; at: Date }): Promise<'ok' | 'busy'>;
}

export interface RegionOccupancy {
  region: FreeRegion;
  admitted: number;
  /** Reservations still taking a place before admission. */
  holds: number;
  state: FreeRegionState;
}

export function liveHoldWindow(at: Date) {
  const graceCutoff = new Date(at.getTime() - HOLD_CLAIM_GRACE_MS).toISOString();
  const claimedCutoff = new Date(at.getTime() - CLAIMED_HOLD_RESERVE_MS).toISOString();
  return sql<boolean>`released_at IS NULL AND (
    (claimed_at IS NULL AND expires_at > ${graceCutoff}::timestamptz)
    OR (claimed_at IS NOT NULL AND claimed_at > ${claimedCutoff}::timestamptz)
  )`;
}

interface ActiveHoldCountInput {
  regionId?: string;
  at: Date;
  excludeOwner?: string;
  maxProvisionAttempts?: number;
}

/**
 * Holds that still take a place in the region: unclaimed and not past the
 * claim grace, or claimed recently, for owners who are not admitted yet.
 * `excludeOwner` leaves out the caller's own hold during their admission.
 */
function activeHoldCount(db: PlatformDB, input: ActiveHoldCountInput) {
  let query = db.executor.selectFrom('growth_waitlist_holds as h')
    .select(sql<string>`count(*)`.as('count'))
    .where(liveHoldWindow(input.at))
    .where(sql<boolean>`NOT ${freeOwnerAdmissionExists(db, input.at, 'h.clerk_user_id', input.maxProvisionAttempts)}`);
  if (input.regionId !== undefined) query = query.where('h.region_id', '=', input.regionId);
  if (input.excludeOwner) query = query.where('h.clerk_user_id', '<>', input.excludeOwner);
  return query;
}

export async function countActiveHolds(db: PlatformDB, input: ActiveHoldCountInput): Promise<number> {
  const row = await activeHoldCount(db, input).executeTakeFirstOrThrow();
  return Number(row.count);
}

export async function readRegionOccupancy(
  db: PlatformDB,
  input: { regionId: string; at: Date; maxProvisionAttempts?: number; excludeOwner?: string; lockRegion?: boolean },
): Promise<RegionOccupancy | null> {
  const owners = countedFreeOwners(db, input.at, input.maxProvisionAttempts).select(sql<string>`count(*)`.as('n'));
  const query = db.executor.selectFrom('growth_free_regions').selectAll()
    .select([owners.as('admitted'), activeHoldCount(db, input).as('holds')]).where('region_id', '=', input.regionId);
  const row = await (input.lockRegion ? query.forShare() : query).executeTakeFirst();
  if (!row) return null;
  const region = toRegion(row);
  const admitted = Number(row.admitted);
  const holds = Number(row.holds);
  const state: FreeRegionState = !region.open ? 'closed' : admitted + holds >= region.cap ? 'full' : 'open';
  return { region, admitted, holds, state };
}

export function createFreeCapacityPort(input: { regionId: string; maxProvisionAttempts?: number }): FreeCapacityPort {
  const reservation = (db: PlatformDB, owner: { clerkUserId: string; at: Date }) =>
    readReservation(db, { ...owner, regionId: input.regionId });
  async function ordinaryCapacity(db: PlatformDB, at: Date): Promise<'ok' | 'busy'> {
    const occupancy = await readRegionOccupancy(db, {
      regionId: input.regionId, at,
      ...(input.maxProvisionAttempts === undefined ? {} : { maxProvisionAttempts: input.maxProvisionAttempts }),
    });
    // A missing region row means growth is not configured: never refuse on that.
    if (!occupancy) return 'ok';
    return occupancy.state === 'open' ? 'ok' : 'busy';
  }
  return {
    releaseInviteHolds,
    releaseStaffInviteHolds,
    reservation,
    redeemReservation: (trx, owner) => redeemReservation(trx, { ...owner, regionId: input.regionId }),
    async admit(trx, { at }) {
      // Serialised with every other admission by the caller's capacity lock;
      // the row lock also orders this read after a concurrent cap edit.
      await sql`SELECT 1 FROM growth_free_regions WHERE region_id = ${input.regionId} FOR SHARE`.execute(trx.executor);
      return ordinaryCapacity(trx, at);
    },
    async peek(db, { clerkUserId, at }) {
      if (await reservation(db, { clerkUserId, at }) === 'live') return 'ok';
      return ordinaryCapacity(db, at);
    },
  };
}
