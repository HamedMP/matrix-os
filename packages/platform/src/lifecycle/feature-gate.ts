import { lifecycleFlagEnabled, type LifecycleFlag } from '@matrix-os/contracts/lifecycle';

/**
 * swarm-stub: featureGate(flag) platform twin from WS-2 (2773 F1; the gateway
 * gate is on eeef3281ad, the platform twin has not landed). Reads the
 * `MATRIX_FLAGS` dev override with the WS-2 rules (`all`, `-name`, parent
 * chain). Fails closed, and a closed gate answers 503 `unavailable`, never 404.
 */
export function featureGateOpen(env: NodeJS.ProcessEnv, flag: LifecycleFlag = 'studio_v2_lifecycle'): boolean {
  return lifecycleFlagEnabled(flag, env.MATRIX_FLAGS);
}

export const LIFECYCLE_UNAVAILABLE = { code: 'unavailable' } as const;
