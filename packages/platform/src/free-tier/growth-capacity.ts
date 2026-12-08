import type { ServerFeatureFlags } from '../feature-flags/server-flags.js';
import type { PlatformDB } from '../db.js';
import { createFreeCapacityPort, readRegionOccupancy } from '../growth/capacity-port.js';
import { loadGrowthConfig } from '../growth/config.js';
import { createGrowthGates } from '../growth/flags.js';
import type { FreeTierConfig } from './config.js';
import type { FreeCapacityPort } from './provision-free-runtime.js';

export function configuredGrowthCapacity(
  env: NodeJS.ProcessEnv, flags: ServerFeatureFlags | undefined, config: FreeTierConfig,
): FreeCapacityPort | undefined {
  const gates = createGrowthGates({ env, flags });
  const loaded = loadGrowthConfig(env);
  if (!loaded.ok) return undefined;
  const region = { regionId: loaded.config.defaultRegion.id, maxProvisionAttempts: config.maxProvisionAttempts };
  const port = createFreeCapacityPort(region);
  // Outside rollout, ordinary admission continues while there is room beyond issued places.
  async function ordinaryRoom(db: PlatformDB, owner: { clerkUserId: string; at: Date }, lockRegion: boolean): Promise<'ok' | 'busy'> {
    const enforceRegionalCap = await gates.enabled('waitlist', owner.clerkUserId);
    const occupancy = await readRegionOccupancy(db, { ...region, at: owner.at, lockRegion });
    if (enforceRegionalCap && occupancy && occupancy.state !== 'open') return 'busy';
    if (!occupancy || occupancy.holds === 0) return 'ok';
    const ceiling = Math.min(config.maxRuntimes, occupancy.region.cap);
    return occupancy.admitted + occupancy.holds >= ceiling ? 'busy' : 'ok';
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
