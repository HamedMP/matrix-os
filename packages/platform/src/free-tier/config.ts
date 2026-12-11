import { featureGateOpen, lifecycleSwitchOpen } from '../lifecycle/feature-gate.js';
import type { ServerFeatureFlags } from '../feature-flags/server-flags.js';
import { FREE_TIER_IDLE_SLEEP_MINUTES_STUDIO_V2 } from '@matrix-os/contracts/free-plan-copy';
import { z } from 'zod/v4';

/**
 * Free plan configuration (spec 2691, ENG-520; ported from PR #3414). The free
 * tier is off unless `MATRIX_FREE_TIER_ENABLED` is `1` or `true`, and it provisions
 * only metal runtimes, so it also needs a configured metal substrate.
 */
export interface FreeTierConfig {
  /** Global ceiling on admitted free owners; admission beyond it is refused as busy. */
  maxRuntimes: number;
  /** Invite-only signup (spec decision D4) unless explicitly opened. */
  inviteRequired: boolean;
  /**
   * Ceiling on free runtimes' funded spend per UTC day, read from the funded
   * reservation ledger (ENG-520 P7). Unset means no free funded admission.
   */
  dailyFundedSpendMicrousd?: number;
  /**
   * The metal build attempt ceiling (`CUSTOMER_VPS_MAX_PROVISION_ATTEMPTS`),
   * supplied at startup: an owner whose builds used every attempt no longer
   * counts against `maxRuntimes`. Unset means the platform default.
   */
  maxProvisionAttempts?: number;
}

export type FreeTierConfigResult =
  | { ok: true; config: FreeTierConfig }
  | { ok: false; reason: 'disabled' }
  | { ok: false; reason: 'incomplete'; invalid: string[] };

const FIELDS = {
  MATRIX_FREE_TIER_MAX_RUNTIMES: z.coerce.number().int().min(1).max(1_000_000),
  MATRIX_FREE_TIER_INVITE_REQUIRED: z.enum(['true', 'false']).default('true'),
  MATRIX_FREE_TIER_DAILY_FUNDED_SPEND_MICROUSD: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
} as const;

const ConfigSchema = z.object(FIELDS);

function isEnabled(value: string | undefined): boolean {
  const flag = value?.trim().toLowerCase();
  return flag === '1' || flag === 'true';
}

/** Read once at startup. Problems are reported by setting name only. */
export function loadFreeTierConfig(env: NodeJS.ProcessEnv): FreeTierConfigResult {
  if (!isEnabled(env.MATRIX_FREE_TIER_ENABLED)) return { ok: false, reason: 'disabled' };
  const raw = Object.fromEntries(Object.keys(FIELDS).map((key) => [key, env[key] === '' ? undefined : env[key]]));
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const invalid = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))].sort();
    return { ok: false, reason: 'incomplete', invalid };
  }
  return {
    ok: true,
    config: {
      maxRuntimes: parsed.data.MATRIX_FREE_TIER_MAX_RUNTIMES,
      inviteRequired: parsed.data.MATRIX_FREE_TIER_INVITE_REQUIRED === 'true',
      ...(parsed.data.MATRIX_FREE_TIER_DAILY_FUNDED_SPEND_MICROUSD === undefined
        ? {} : { dailyFundedSpendMicrousd: parsed.data.MATRIX_FREE_TIER_DAILY_FUNDED_SPEND_MICROUSD }),
    },
  };
}

/** Startup wrapper: an incomplete configuration is logged by setting name and leaves the free tier off. */
export function loadConfiguredFreeTier(
  env: NodeJS.ProcessEnv,
  log: (message: string) => void = (message) => console.warn(message),
): FreeTierConfig | undefined {
  const loaded = loadFreeTierConfig(env);
  if (loaded.ok) return loaded.config;
  if (loaded.reason === 'incomplete') log(`[platform] free tier disabled; invalid settings: ${loaded.invalid.join(', ')}`);
  return undefined;
}

/** Spec 2792 LC-4 / Q1: the free computer sleeps after 6 h idle under Studio v2; 60 min before it. */
export { FREE_TIER_IDLE_SLEEP_MINUTES_STUDIO_V2 };
export const FREE_TIER_IDLE_SLEEP_MINUTES_LEGACY = 60;
const IdleSleepMinutesSchema = z.coerce.number().int().min(15).max(1440);

function loadStudioIdleSleepMinutes(env: NodeJS.ProcessEnv): number {
  const raw = env.MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES?.trim();
  const parsed = raw ? IdleSleepMinutesSchema.safeParse(raw) : undefined;
  if (parsed && !parsed.success) throw new Error('MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES must be a whole number from 15 to 1440');
  return parsed?.data ?? FREE_TIER_IDLE_SLEEP_MINUTES_STUDIO_V2;
}

/** Threshold for callers without a runtime flag service. */
export function loadFreeTierIdleSleepMinutes(env: NodeJS.ProcessEnv): number {
  const studioMinutes = loadStudioIdleSleepMinutes(env);
  return featureGateOpen(env) ? studioMinutes : FREE_TIER_IDLE_SLEEP_MINUTES_LEGACY;
}

/** Validate the override at startup and resolve the platform-wide policy when used. */
export function createFreeTierIdleSleepMinutesResolver(deps: { env: NodeJS.ProcessEnv; flags?: ServerFeatureFlags }) {
  const studioMinutes = loadStudioIdleSleepMinutes(deps.env);
  return async () => await lifecycleSwitchOpen(deps) ? studioMinutes : FREE_TIER_IDLE_SLEEP_MINUTES_LEGACY;
}
