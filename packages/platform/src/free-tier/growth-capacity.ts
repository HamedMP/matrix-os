import type { ServerFeatureFlags } from '../feature-flags/server-flags.js';
import { createFreeCapacityPort } from '../growth/capacity-port.js';
import { loadGrowthConfig } from '../growth/config.js';
import { createGrowthGates } from '../growth/flags.js';
import type { FreeCapacityPort } from './provision-free-runtime.js';

export function configuredGrowthCapacity(
  env: NodeJS.ProcessEnv, flags: ServerFeatureFlags | undefined, maxProvisionAttempts: number | undefined,
): FreeCapacityPort | undefined {
  const gates = createGrowthGates({ env, flags });
  if (!gates.umbrellaOn) return undefined;
  const loaded = loadGrowthConfig(env);
  if (!loaded.ok) return undefined;
  const port = createFreeCapacityPort({ regionId: loaded.config.defaultRegion.id, maxProvisionAttempts });
  // The rollout controls ordinary regional admission. Grants already issued
  // still need their hold and invite settled together on redemption or removal.
  return {
    ...port,
    admit: async (trx, owner) => await gates.enabled('waitlist', owner.clerkUserId) ? port.admit(trx, owner) : 'ok',
    peek: async (db, owner) => await gates.enabled('waitlist', owner.clerkUserId) ? port.peek(db, owner) : 'ok',
  };
}
