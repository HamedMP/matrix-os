import {
  PLATFORM_FEATURE_FLAGS,
  resolveRuntimeSwitch,
  type ServerFeatureFlags,
} from '../feature-flags/server-flags.js';

/**
 * WS-16 feature gates (spec 2793 §9). A growth feature is on only when the
 * Studio v2 umbrella flags are on AND its own kill switch is on.
 *
 * swarm-stub: featureGate(flag) from WS-2. Until WS-2's platform `featureGate`
 * lands, the umbrella is read from the `MATRIX_FLAGS` dev list (2773 F1) and the
 * kill switch from PostHog through `resolveRuntimeSwitch`, failing closed on an
 * unknown flag. Without a PostHog key the kill switch follows the umbrella, so
 * the dev build turns everything on with `MATRIX_FLAGS=studio_v2,studio_v2_growth`.
 */

export const GROWTH_KILL_SWITCHES = {
  waitlist: PLATFORM_FEATURE_FLAGS.growthWaitlist,
  starterCampaigns: PLATFORM_FEATURE_FLAGS.growthStarterCampaigns,
  abuseAutopause: PLATFORM_FEATURE_FLAGS.growthAbuseAutopause,
  firstAgent: PLATFORM_FEATURE_FLAGS.growthFirstAgent,
  activation: PLATFORM_FEATURE_FLAGS.growthActivation,
  runShares: PLATFORM_FEATURE_FLAGS.growthRunShares,
  referrals: PLATFORM_FEATURE_FLAGS.growthReferrals,
  exportImports: PLATFORM_FEATURE_FLAGS.growthExportImports,
  importInsights: PLATFORM_FEATURE_FLAGS.growthImportInsights,
  gmailPublicAccess: PLATFORM_FEATURE_FLAGS.gmailPublicAccess,
} as const;

export type GrowthFeature = keyof typeof GROWTH_KILL_SWITCHES;

export const GROWTH_UMBRELLA_FLAGS = ['studio_v2', 'studio_v2_growth'] as const;
const MAX_FLAG_LIST_LENGTH = 4096;

/** The `MATRIX_FLAGS` dev list: comma or whitespace separated snake_case ids. */
export function parseDevFlagList(value: string | undefined): ReadonlySet<string> {
  if (!value || value.length > MAX_FLAG_LIST_LENGTH) return new Set();
  return new Set(value.split(/[\s,]+/).map((item) => item.trim()).filter((item) => /^[a-z0-9_-]{1,64}$/.test(item)));
}

export interface GrowthGates {
  /** Whether `feature` is on for this owner (or a fixed platform id for global work). */
  enabled(feature: GrowthFeature, distinctId: string): Promise<boolean>;
  /** Umbrella only: Studio v2 growth is switched on for this deployment. */
  readonly umbrellaOn: boolean;
}

export function createGrowthGates(input: { env: NodeJS.ProcessEnv; flags?: ServerFeatureFlags }): GrowthGates {
  const devFlags = parseDevFlagList(input.env.MATRIX_FLAGS);
  const umbrellaOn = GROWTH_UMBRELLA_FLAGS.every((flag) => devFlags.has(flag));
  return {
    umbrellaOn,
    async enabled(feature, distinctId) {
      if (!umbrellaOn) return false;
      try {
        return await resolveRuntimeSwitch(input.flags, {
          flag: GROWTH_KILL_SWITCHES[feature], whenUnconfigured: true, whenUnknown: false,
        }, { distinctId });
      } catch (error: unknown) {
        console.warn('[growth] flag evaluation failed', error instanceof Error ? error.name : 'unknown');
        return false;
      }
    },
  };
}
