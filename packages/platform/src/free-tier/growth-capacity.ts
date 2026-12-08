import { DEFAULT_FREE_REGION_ID, GrowthRegionIdSchema } from '@matrix-os/contracts/growth';
import type { ServerFeatureFlags } from '../feature-flags/server-flags.js';
import type { PlatformDB } from '../db.js';
import { countActiveHolds, createFreeCapacityPort, readRegionOccupancy } from '../growth/capacity-port.js';
import { loadGrowthConfig } from '../growth/config.js';
import { createGrowthGates } from '../growth/flags.js';
import type { FreeTierConfig } from './config.js';
import { countFreeOwners } from './invites.js';
import type { FreeCapacityPort } from './provision-free-runtime.js';

export function configuredGrowthCapacity(
  env: NodeJS.ProcessEnv, flags: ServerFeatureFlags | undefined, config: FreeTierConfig,
): FreeCapacityPort | undefined {
  const gates = createGrowthGates({ env, flags });
  const loaded = loadGrowthConfig(env);
  const configuredRegion = GrowthRegionIdSchema.safeParse(env.GROWTH_DEFAULT_REGION || DEFAULT_FREE_REGION_ID);
  if (!configuredRegion.success) return undefined;
  const region = { regionId: configuredRegion.data, maxProvisionAttempts: config.maxProvisionAttempts };
  const port = createFreeCapacityPort(region);
  // Outside rollout, ordinary admission continues while there is room beyond issued places.
  async function ordinaryRoom(db: PlatformDB, owner: { clerkUserId: string; at: Date }, lockRegion: boolean): Promise<'ok' | 'busy'> {
    const enforceRegionalCap = loaded.ok && await gates.enabled('waitlist', owner.clerkUserId);
    const occupancy = await readRegionOccupancy(db, { ...region, at: owner.at, lockRegion });
    if (enforceRegionalCap && occupancy && occupancy.state !== 'open') return 'busy';
    if (occupancy && occupancy.holds > 0 && occupancy.admitted + occupancy.holds >= occupancy.region.cap) return 'busy';
    const globalHolds = await countActiveHolds(db, { at: owner.at, maxProvisionAttempts: config.maxProvisionAttempts });
    if (!globalHolds) return 'ok';
    const admitted = occupancy?.admitted ?? await countFreeOwners(db, owner.at, config.maxProvisionAttempts);
    return admitted + globalHolds >= config.maxRuntimes ? 'busy' : 'ok';
  }
  return {
    ...port,
    admit: (trx, owner) => ordinaryRoom(trx, owner, true),
    async peek(db, owner) {
      if (await port.reservation(db, owner) === 'live') return 'ok';
      return ordinaryRoom(db, owner, false);
    },
  };
}
