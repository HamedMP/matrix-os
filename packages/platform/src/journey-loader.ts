import type { PlatformDB } from './db.js';
import {
  loadJourney,
  type FreePlanEligibilityResolver,
  type JourneyReadinessAnnotation,
  type JourneyState,
} from './journey.js';

/**
 * Everything that decides a user's journey phase. `/api/journey` and the
 * internal Guardian API both build their reader from one of these, so they
 * always derive the same phase and never record alternating transitions.
 */
export interface JourneyLoaderConfig {
  db: PlatformDB;
  appOrigin: string;
  maxProvisionAttempts: number;
  settlingWindowMs?: number;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  /** Free-plan eligibility (spec 2691); absent when the free tier is not configured. */
  resolveFreePlanEligibility?: FreePlanEligibilityResolver;
  resolveReadiness?: (clerkUserId: string) => Promise<JourneyReadinessAnnotation | undefined>;
}

export type JourneyLoader = (clerkUserId: string, runtimeSlot?: string) => Promise<JourneyState>;

export function createJourneyLoader(config: JourneyLoaderConfig): JourneyLoader {
  const now = config.now ?? (() => new Date());
  return async (clerkUserId, runtimeSlot) => {
    const readiness = config.resolveReadiness ? await config.resolveReadiness(clerkUserId) : undefined;
    return loadJourney(clerkUserId, {
      db: config.db,
      now,
      settlingWindowMs: config.settlingWindowMs,
      maxProvisionAttempts: config.maxProvisionAttempts,
      appOrigin: config.appOrigin,
      env: config.env,
      runtimeSlot,
      readiness,
      ...(config.resolveFreePlanEligibility ? { resolveFreePlanEligibility: config.resolveFreePlanEligibility } : {}),
    });
  };
}
