/**
 * Who may use the software factory (spec 2730, ENG-608): the server-side
 * `software-factory` PostHog flag, evaluated per Clerk user through
 * `resolveRuntimeSwitch`. It gates hiring factory computers, installing
 * Linear, connecting GitHub repos, binding a factory Slack channel, and the
 * access the owner's main computer reports in Control Tower.
 *
 * - Flags configured (production): the flag decides; cold start, a flag
 *   missing from the project, or an evaluation failure answer false.
 * - No flags key (local dev, self-host): `MATRIX_FACTORY_INTERNAL_OWNERS`
 *   decides. That list is a development fallback, not the production gate.
 */
import { PLATFORM_FEATURE_FLAGS, resolveRuntimeSwitch, type ServerFeatureFlags } from "../feature-flags/server-flags.js";

const CLERK_USER_ID = /^[A-Za-z0-9_-]{1,128}$/;

export interface FactoryAccess {
  /** True when this Clerk user may use the factory. Never throws. */
  allowed(clerkUserId: string): Promise<boolean>;
}

export function createFactoryAccess(options: {
  flags: ServerFeatureFlags | undefined;
  /** `MATRIX_FACTORY_INTERNAL_OWNERS`: used only when no flags key is configured. */
  fallbackOwners: ReadonlySet<string>;
  log?: (message: string) => void;
}): FactoryAccess {
  const log = options.log ?? ((message: string) => console.warn(`[platform-factory] ${message}`));
  return {
    async allowed(clerkUserId) {
      if (!CLERK_USER_ID.test(clerkUserId)) return false;
      try {
        return await resolveRuntimeSwitch(options.flags, {
          flag: PLATFORM_FEATURE_FLAGS.softwareFactory,
          whenUnconfigured: options.fallbackOwners.has(clerkUserId),
          whenUnknown: false,
        }, { distinctId: clerkUserId });
      } catch (error: unknown) {
        log(`software-factory flag evaluation failed: ${error instanceof Error ? error.name : "UnknownError"}`);
        return false;
      }
    },
  };
}
