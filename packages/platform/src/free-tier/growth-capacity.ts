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
): FreeCapacityPort {
  const gates = createGrowthGates({ env, flags });
  const loaded = loadGrowthConfig(env);
  const configuredRegion = GrowthRegionIdSchema.safeParse(env.GROWTH_DEFAULT_REGION || DEFAULT_FREE_REGION_ID);
  const region = { regionId: configuredRegion.data ?? DEFAULT_FREE_REGION_ID, maxProvisionAttempts: config.maxProvisionAttempts };
  const port = createFreeCapacityPort(region);
  // With no valid local region, identify bound grants for refusal and keep standalone grants eligible.
  const reservation: FreeCapacityPort['reservation'] = async (db, owner) => {
    const state = await port.reservation(db, owner);
    return !configuredRegion.success && state === 'live' ? 'invalid' : state;
  };
  // Outside rollout, ordinary admission continues while there is room beyond issued places.
  async function ordinaryRoom(db: PlatformDB, owner: { clerkUserId: string; at: Date }, lockRegion: boolean): Promise<'ok' | 'busy'> {
    const enforceRegionalCap = loaded.ok && await gates.enabled('waitlist', owner.clerkUserId);
    const occupancy = configuredRegion.success ? await readRegionOccupancy(db, { ...region, at: owner.at, lockRegion }) : null;
    if (enforceRegionalCap && occupancy && occupancy.state !== 'open') return 'busy';
    if (occupancy && occupancy.holds > 0 && occupancy.admitted + occupancy.holds >= occupancy.region.cap) return 'busy';
    const globalHolds = await countActiveHolds(db, { at: owner.at, maxProvisionAttempts: config.maxProvisionAttempts });
    if (!globalHolds) return 'ok';
    const admitted = occupancy?.admitted ?? await countFreeOwners(db, owner.at, config.maxProvisionAttempts);
    return admitted + globalHolds >= config.maxRuntimes ? 'busy' : 'ok';
  }
  return {
    ...port,
    reservation,
    redeemReservation: configuredRegion.success ? port.redeemReservation : async () => 'invalid',
    admit: (trx, owner) => ordinaryRoom(trx, owner, true),
    async peek(db, owner) {
      if (await reservation(db, owner) === 'live') return 'ok';
      return ordinaryRoom(db, owner, false);
    },
  };
}
