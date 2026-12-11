import { lifecycleFlagEnabled, type LifecycleFlag } from '@matrix-os/contracts/lifecycle';
import {
  PLATFORM_FEATURE_FLAGS,
  resolveRuntimeSwitch,
  type RuntimeSwitch,
  type ServerFeatureFlags,
} from '../feature-flags/server-flags.js';

/**
 * The Studio v2 lifecycle switch on the platform (spec 2792; repo rule: env
 * capability AND PostHog flag). `MATRIX_FLAGS` is the installed capability
 * (and the dev-build override, until WS-2's platform featureGate lands); the
 * PostHog flag `studio-v2-lifecycle` is the runtime switch, resolved through
 * `resolveRuntimeSwitch`: unconfigured keeps the env behaviour, unknown fails
 * closed. A closed gate answers 503 `unavailable`, never 404.
 */
export const STUDIO_V2_LIFECYCLE_SWITCH: RuntimeSwitch = {
  flag: PLATFORM_FEATURE_FLAGS.studioV2Lifecycle,
  whenUnconfigured: true,
  whenUnknown: false,
};

/** The installed capability alone (sync); use `lifecycleSwitchOpen` for request paths. */
export function featureGateOpen(env: NodeJS.ProcessEnv, flag: LifecycleFlag = 'studio_v2_lifecycle'): boolean {
  return lifecycleFlagEnabled(flag, env.MATRIX_FLAGS);
}

/** Capability AND the PostHog switch, for one owner (or the platform when no owner is known). */
export async function lifecycleSwitchOpen(
  deps: { env: NodeJS.ProcessEnv; flags?: ServerFeatureFlags },
  clerkUserId?: string | null,
): Promise<boolean> {
  if (!featureGateOpen(deps.env)) return false;
  return resolveRuntimeSwitch(deps.flags, STUDIO_V2_LIFECYCLE_SWITCH, { distinctId: clerkUserId ?? 'platform:studio-v2-lifecycle' });
}

export const LIFECYCLE_UNAVAILABLE = { code: 'unavailable' } as const;
