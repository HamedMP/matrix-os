import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';
import { readRegionOccupancy } from './capacity-port.js';
import { inviteNext, MAX_INVITES_PER_ACTION } from './holds-repository.js';
import { listFreeRegions } from './regions-repository.js';

/**
 * Invite pacing per region (spec 2793 R-WL-8). `auto` invites as places free
 * up, keeping admitted + holds under 90% of the cap; `fixed` invites at most
 * `invites_per_day` in any rolling 24 h.
 */
export const AUTO_TARGET_FRACTION = 0.9;

export async function paceInvites(db: PlatformDB, input: {
  at: Date;
  maxProvisionAttempts?: number;
  onInvited?: (ownerId: string, regionId: string) => void;
}): Promise<Record<string, number>> {
  const invited: Record<string, number> = {};
  for (const region of await listFreeRegions(db)) {
    if (!region.open) continue;
    let count: number;
    if (region.inviteMode === 'auto') {
      const occupancy = await readRegionOccupancy(db, {
        regionId: region.id, at: input.at,
        ...(input.maxProvisionAttempts === undefined ? {} : { maxProvisionAttempts: input.maxProvisionAttempts }),
      });
      if (!occupancy) continue;
      count = Math.floor(region.cap * AUTO_TARGET_FRACTION) - occupancy.admitted - occupancy.holds;
    } else {
      const since = new Date(input.at.getTime() - 86_400_000).toISOString();
      const row = await db.executor.selectFrom('growth_waitlist_holds').select(sql<string>`count(*)`.as('count'))
        .where('region_id', '=', region.id).where(sql<boolean>`created_at::timestamptz > ${since}::timestamptz`)
        .executeTakeFirstOrThrow();
      count = region.invitesPerDay - Number(row.count);
    }
    if (count <= 0) continue;
    // The allowance is rechecked under the capacity lock per invitation, so overlapping passes stay within it.
    const pacing = region.inviteMode === 'auto' ? { maxOccupied: Math.floor(region.cap * AUTO_TARGET_FRACTION) } : { perDay: region.invitesPerDay };
    const result = await inviteNext(db, {
      regionId: region.id, count: Math.min(count, MAX_INVITES_PER_ACTION), at: input.at, invitedBy: 'growth-pacer', pacing,
      ...(input.maxProvisionAttempts === undefined ? {} : { maxProvisionAttempts: input.maxProvisionAttempts }),
      onInvited: (hold) => input.onInvited?.(hold.clerkUserId, region.id),
    });
    if (result.kind === 'invited' && result.holds.length > 0) {
      invited[region.id] = result.holds.length;
    }
  }
  return invited;
}
