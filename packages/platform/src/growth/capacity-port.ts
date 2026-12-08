import { sql } from 'kysely';
import type { FreeRegionState } from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { countFreeOwners } from '../free-tier/invites.js';
import { getFreeRegion, type FreeRegion } from './regions-repository.js';

/**
 * Region capacity for the free plan (spec 2793 R-WL-1, R-WL-5; interfaces.md
 * WS-15 ↔ WS-16). WS-15's free admission calls `FreeCapacityPort.admit` under
 * its capacity advisory lock (`provision-free-runtime.ts`), so the region cap
 * and the global ceiling are checked by the same serialized step.
 *
 * Only EU metal exists today (Q6), so every admitted free owner counts against
 * the default region. Holds (A2) will count against the cap too.
 */
export interface FreeCapacityPort {
  /** Inside the admission transaction, after the capacity lock: 'busy' refuses the owner. */
  admit(trx: PlatformDB, input: { clerkUserId: string; at: Date }): Promise<'ok' | 'busy'>;
  /**
   * The same decision as `admit`, read-only: no lock, no writes, no hold taken.
   * For offers (WS-15 /billing/offers) so the Free card never says open when
   * admission would refuse. Only `admit` under the capacity lock is authoritative.
   */
  peek?(db: PlatformDB, input: { clerkUserId: string; at: Date }): Promise<'ok' | 'busy'>;
}

export interface RegionOccupancy {
  region: FreeRegion;
  admitted: number;
  /** Unclaimed, unexpired holds; zero until holds land (A2). */
  holds: number;
  state: FreeRegionState;
}

/** Counts that A2 extends; kept separate so the admin page and admission agree. */
export async function countActiveHolds(db: PlatformDB, regionId: string, at: Date): Promise<number> {
  void db; void regionId; void at;
  return 0;
}

export async function readRegionOccupancy(
  db: PlatformDB,
  input: { regionId: string; at: Date; maxProvisionAttempts?: number },
): Promise<RegionOccupancy | null> {
  const region = await getFreeRegion(db, input.regionId);
  if (!region) return null;
  const [admitted, holds] = await Promise.all([
    countFreeOwners(db, input.at, input.maxProvisionAttempts),
    countActiveHolds(db, input.regionId, input.at),
  ]);
  const state: FreeRegionState = !region.open ? 'closed' : admitted + holds >= region.cap ? 'full' : 'open';
  return { region, admitted, holds, state };
}

export function createFreeCapacityPort(input: { regionId: string; maxProvisionAttempts?: number }): FreeCapacityPort {
  async function decide(db: PlatformDB, at: Date): Promise<'ok' | 'busy'> {
    const occupancy = await readRegionOccupancy(db, {
      regionId: input.regionId, at,
      ...(input.maxProvisionAttempts === undefined ? {} : { maxProvisionAttempts: input.maxProvisionAttempts }),
    });
    // A missing region row means growth is not configured: never refuse on that.
    if (!occupancy) return 'ok';
    return occupancy.state === 'open' ? 'ok' : 'busy';
  }
  return {
    async admit(trx, { at }) {
      // Serialised with every other admission by the caller's capacity lock;
      // the row lock also orders this read after a concurrent cap edit.
      await sql`SELECT 1 FROM growth_free_regions WHERE region_id = ${input.regionId} FOR SHARE`.execute(trx.executor);
      return decide(trx, at);
    },
    async peek(db, { at }) {
      return decide(db, at);
    },
  };
}
