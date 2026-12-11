import { createHmac, hkdfSync } from 'node:crypto';
import { z } from 'zod/v4';
import { DEFAULT_FREE_REGION_ID, GrowthRegionIdSchema } from '@matrix-os/contracts/growth';

/**
 * WS-16 platform configuration (spec 2793 §8 "Secrets and config"), parsed once
 * at startup. Secrets are never logged; problems are reported by setting name.
 */
export interface GrowthConfig {
  /** Key for the email HMAC (R-AB-1, R-WL-2); never a plain hash, never logged. */
  emailHmacKey: Buffer;
  /** Separate platform key for retry-stable claim tokens. */
  claimTokenKey: Buffer;
  defaultRegion: { id: string; label: string };
  /** Seed cap for the default region: the existing global free ceiling. */
  defaultRegionCap: number;
  sleepAfterMinutes?: number;
  /** Clerk Backend API secret, for the verified email (R-WL-2). */
  clerkSecretKey?: string;
}

const MIN_SECRET_LENGTH = 32;

const Schema = z.object({
  GROWTH_EMAIL_HMAC_SECRET: z.string().min(MIN_SECRET_LENGTH).max(512).optional(),
  PLATFORM_SECRET: z.string().min(16).max(512).optional(),
  GROWTH_DEFAULT_REGION: GrowthRegionIdSchema.default(DEFAULT_FREE_REGION_ID),
  GROWTH_DEFAULT_REGION_LABEL: z.string().min(1).max(64).default('Europe'),
  MATRIX_FREE_TIER_MAX_RUNTIMES: z.coerce.number().int().min(0).max(1_000_000).default(0),
  CLERK_SECRET_KEY: z.string().startsWith('sk_').max(512).optional(),
});

export type GrowthConfigResult =
  | { ok: true; config: GrowthConfig }
  | { ok: false; invalid: string[] };

export function loadGrowthConfig(env: NodeJS.ProcessEnv): GrowthConfigResult {
  const keys = Object.keys(Schema.shape);
  const raw = Object.fromEntries(keys.map((key) => [key, env[key] === '' ? undefined : env[key]]));
  const parsed = Schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, invalid: [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))].sort() };
  }
  const data = parsed.data;
  // A dedicated secret wins; otherwise derive a separate key from the platform
  // secret so the HMAC key never equals a credential used elsewhere.
  const material = data.GROWTH_EMAIL_HMAC_SECRET ?? data.PLATFORM_SECRET;
  if (!material) return { ok: false, invalid: ['GROWTH_EMAIL_HMAC_SECRET'] };
  const emailHmacKey = Buffer.from(hkdfSync('sha256', material, 'matrix-growth', 'email-hmac-v1', 32));
  const sleepAfterMinutes = Number(env.MATRIX_FREE_SLEEP_AFTER_MINUTES);
  return {
    ok: true,
    config: {
      emailHmacKey,
      claimTokenKey: Buffer.from(hkdfSync('sha256', material, 'matrix-growth', 'claim-token-v1', 32)),
      defaultRegion: { id: data.GROWTH_DEFAULT_REGION, label: data.GROWTH_DEFAULT_REGION_LABEL },
      defaultRegionCap: data.MATRIX_FREE_TIER_MAX_RUNTIMES,
      ...(Number.isInteger(sleepAfterMinutes) && sleepAfterMinutes > 0 && sleepAfterMinutes <= 10_080 ? { sleepAfterMinutes } : {}),
      ...(data.CLERK_SECRET_KEY ? { clerkSecretKey: data.CLERK_SECRET_KEY } : {}),
    },
  };
}

/** Providers whose addresses ignore dots and `+tags` in the local part (R-AB-1). */
const DOT_INSENSITIVE_DOMAINS = new Set(['gmail.com', 'googlemail.com']);
const PLUS_TAG_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com',
  'icloud.com', 'me.com', 'fastmail.com', 'proton.me', 'protonmail.com', 'yahoo.com']);

/** Lower-cases; removes dots and `+tag` for known providers, so variants of one inbox collide. */
export function normalizeEmailForHmac(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf('@');
  if (at <= 0) return trimmed;
  let local = trimmed.slice(0, at);
  let domain = trimmed.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (PLUS_TAG_DOMAINS.has(domain)) local = local.split('+')[0] ?? local;
  if (DOT_INSENSITIVE_DOMAINS.has(domain)) local = local.replaceAll('.', '');
  return `${local}@${domain}`;
}

export function emailHmac(key: Buffer, email: string): string {
  return createHmac('sha256', key).update(normalizeEmailForHmac(email)).digest('hex');
}
