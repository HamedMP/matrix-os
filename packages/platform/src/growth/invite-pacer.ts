import type { PlatformDB } from '../db.js';
import { inviteNext, MAX_INVITES_PER_ACTION } from './holds-repository.js';
import { listFreeRegions } from './regions-repository.js';

/**
 * Invite pacing per region (spec 2793 R-WL-8). `auto` invites as places free
 * up, keeping admitted + holds under 90% of the cap; `fixed` invites at most
 * `invites_per_day` in any rolling 24 h.
 */
export async function paceInvites(db: PlatformDB, input: {
  at: Date;
  maxRuntimes?: number;
  maxProvisionAttempts?: number;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  isOwnerEligible?: (ownerId: string) => Promise<boolean>;
  onInvited?: (ownerId: string, regionId: string) => void;
}): Promise<Record<string, number>> {
  const invited: Record<string, number> = {};
  if (input.signal?.aborted) return invited;
  for (const region of await listFreeRegions(db)) {
    if (input.signal?.aborted) break;
    // Each invitation reads the allowance from the locked region row.
    const result = await inviteNext(db, {
      ...input, regionId: region.id, count: MAX_INVITES_PER_ACTION, invitedBy: 'growth-pacer', paced: true,
      onInvited: (hold) => input.onInvited?.(hold.clerkUserId, region.id),
    });
    if (result.kind === 'invited' && result.holds.length > 0) {
      invited[region.id] = result.holds.length;
    }
  }
  return invited;
}
