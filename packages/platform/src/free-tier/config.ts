import { z } from 'zod/v4';
import { featureGateOpen } from '../lifecycle/feature-gate.js';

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
export { FREE_TIER_IDLE_SLEEP_MINUTES_STUDIO_V2 } from '@matrix-os/contracts/free-plan-copy';
import { FREE_TIER_IDLE_SLEEP_MINUTES_STUDIO_V2 } from '@matrix-os/contracts/free-plan-copy';
export const FREE_TIER_IDLE_SLEEP_MINUTES_LEGACY = 60;
const IdleSleepMinutesSchema = z.coerce.number().int().min(15).max(1440);

/**
 * `MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES` (15-1440). Unset takes 360 while
 * `studio_v2_lifecycle` is on and today's 60 otherwise, so unsetting it and
 * restarting restores the old threshold. An invalid value throws at startup.
 */
export function loadFreeTierIdleSleepMinutes(env: NodeJS.ProcessEnv): number {
  const raw = env.MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES?.trim();
  if (!raw) {
    return featureGateOpen(env) ? FREE_TIER_IDLE_SLEEP_MINUTES_STUDIO_V2 : FREE_TIER_IDLE_SLEEP_MINUTES_LEGACY;
  }
  const parsed = IdleSleepMinutesSchema.safeParse(raw);
  if (!parsed.success) throw new Error('MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES must be a whole number from 15 to 1440');
  return parsed.data;
}
