import { resolveRuntimeSwitch, PLATFORM_FEATURE_FLAGS, type RuntimeSwitch, type ServerFeatureFlags } from '../feature-flags/server-flags.js';

/**
 * Plans above Builder (Max, 64 GB) are not sold (Hamed, 2026-12-08): 64 GB is
 * "Contact us / join the waitlist". The code paths stay dark behind the
 * PostHog switch `large-plan-sales`, off when PostHog is unconfigured or
 * unknown. Existing Max subscriptions keep their plan, prices and recovery.
 */
export const LARGE_PLAN_SALES_SWITCH: RuntimeSwitch = {
  flag: PLATFORM_FEATURE_FLAGS.largePlanSales,
  whenUnconfigured: false,
  whenUnknown: false,
};

export const LARGE_PLAN_SLUGS: ReadonlySet<string> = new Set(['matrix_max']);

export async function largePlanSalesOpen(flags: ServerFeatureFlags | undefined, clerkUserId: string): Promise<boolean> {
  return resolveRuntimeSwitch(flags, LARGE_PLAN_SALES_SWITCH, { distinctId: clerkUserId });
}
