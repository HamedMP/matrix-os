import {
  STUDIO_V2_FLAGS, STUDIO_V2_FLAG_NAMES, parseMatrixFlagsEnv, resolveStudioV2Flags,
  type StudioV2Flag, type StudioV2FlagValues,
} from '@matrix-os/contracts/public-api';
import type { PlatformFeatureFlag, ServerFeatureFlags } from '../feature-flags/server-flags.js';

/** The PostHog key of a Studio v2 flag: its kebab-case key when it has one, else its id. */
export function studioV2PosthogKey(flag: StudioV2Flag): string {
  return STUDIO_V2_FLAGS[flag].posthogKey ?? flag;
}

const SAFE_SUBJECT = /^[A-Za-z0-9][A-Za-z0-9_:.-]{0,127}$/;

/**
 * Platform twin of the gateway `featureGate` (spec 2773 F1). `rawValues` is
 * what a gateway fetches: per-flag PostHog values for one owner, unknown flags
 * left out. `resolved` applies the platform's own env kill switches and
 * `MATRIX_FLAGS` the same way a gateway does.
 */
export function createPlatformFeatureGate(options: { flags?: ServerFeatureFlags; env: NodeJS.ProcessEnv }) {
  const devOverride = parseMatrixFlagsEnv(options.env.MATRIX_FLAGS);
  async function rawValues(clerkUserId: string): Promise<StudioV2FlagValues> {
    const values: StudioV2FlagValues = {};
    if (!options.flags?.configured || !SAFE_SUBJECT.test(clerkUserId)) return values;
    await Promise.all(STUDIO_V2_FLAG_NAMES.map(async (flag) => {
      try {
        // Studio v2 keys live in STUDIO_V2_FLAGS, not PLATFORM_FEATURE_FLAGS; evaluation is by key.
        const value = await options.flags!.evaluate(studioV2PosthogKey(flag) as PlatformFeatureFlag, { distinctId: clerkUserId });
        if (value !== undefined) values[flag] = value;
      } catch (error: unknown) {
        console.warn('[platform-feature-gate] evaluation failed', { flag, name: error instanceof Error ? error.name : 'UnknownError' });
      }
    }));
    return values;
  }
  return {
    rawValues,
    async resolved(clerkUserId: string): Promise<Record<StudioV2Flag, boolean>> {
      const platform = await rawValues(clerkUserId);
      return resolveStudioV2Flags({ env: options.env, platform: options.flags?.configured ? platform : null, devOverride });
    },
  };
}
export type PlatformFeatureGate = ReturnType<typeof createPlatformFeatureGate>;
