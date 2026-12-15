import { sql } from 'kysely';
import type { FreeRegionState } from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { freeOwnerAdmissionExists, countedFreeOwners } from '../free-tier/invites.js';
import { CLAIMED_HOLD_RESERVE_MS, HOLD_CLAIM_GRACE_MS } from './hold-timing.js';
import { toRegion, type FreeRegion } from './regions-repository.js';

export { CLAIMED_HOLD_RESERVE_MS, HOLD_CLAIM_GRACE_MS };

/**
 * Region capacity for the free plan (spec 2793 R-WL-1, R-WL-5; interfaces.md
 * WS-15 ↔ WS-16). WS-15's free admission calls `FreeCapacityPort.admit` under
 * its capacity advisory lock (`provision-free-runtime.ts`), so the region cap
 * and the global ceiling are checked by the same serialized step.
 *
 * Only EU metal exists today (Q6), so every admitted free owner counts against
 * the default region. Unclaimed holds count against the cap too, except the
 * admitting owner's own hold, so a claim can never be refused as busy.
 */
export interface FreeCapacityPort {
  /** Inside the admission transaction, after the capacity lock: 'busy' refuses the owner. */
  admit(trx: PlatformDB, input: { clerkUserId: string; at: Date }): Promise<'ok' | 'busy'>;
  /**
   * The same decision as `admit`, read-only: no lock, no writes, no hold taken.
   * For offers (WS-15 /billing/offers) so the Free card never says open when
   * admission would refuse. Only `admit` under the capacity lock is authoritative.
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

/**
 * Holds that still take a place in the region: unclaimed and not past the
 * claim grace, or claimed recently, for owners who are not admitted yet.
 * `excludeOwner` leaves out the caller's own hold during their admission.
 */
function activeHoldCount(
  db: PlatformDB,
  input: { regionId: string; at: Date; excludeOwner?: string; maxProvisionAttempts?: number },
) {
  let query = db.executor.selectFrom('growth_waitlist_holds as h')
    .select(sql<string>`count(*)`.as('count'))
    .where('h.region_id', '=', input.regionId)
    .where(liveHoldWindow(input.at))
    .where(sql<boolean>`NOT ${freeOwnerAdmissionExists(db, input.at, 'h.clerk_user_id', input.maxProvisionAttempts)}`);
  if (input.excludeOwner) query = query.where('h.clerk_user_id', '<>', input.excludeOwner);
  return query;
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
  async function decide(db: PlatformDB, clerkUserId: string, at: Date): Promise<'ok' | 'busy'> {
    const occupancy = await readRegionOccupancy(db, {
      regionId: input.regionId, at, excludeOwner: clerkUserId,
      ...(input.maxProvisionAttempts === undefined ? {} : { maxProvisionAttempts: input.maxProvisionAttempts }),
    });
    // A missing region row means growth is not configured: never refuse on that.
    if (!occupancy) return 'ok';
    return occupancy.state === 'open' ? 'ok' : 'busy';
  }
  return {
    async admit(trx, { clerkUserId, at }) {
      // Serialised with every other admission by the caller's capacity lock;
      // the row lock also orders this read after a concurrent cap edit.
      await sql`SELECT 1 FROM growth_free_regions WHERE region_id = ${input.regionId} FOR SHARE`.execute(trx.executor);
      return decide(trx, clerkUserId, at);
    },
    async peek(db, { clerkUserId, at }) {
      return decide(db, clerkUserId, at);
    },
  };
}
