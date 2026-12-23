import type { Context } from 'hono';
import type { MatrixAppStoreErrorCode } from '@matrix-os/contracts';
import type { FundedModelProbeService } from '../ai-funded-model-probes.js';
import type { AiFundedPolicyRepository } from '../ai-funded-policy-repository.js';
import type { PlatformDB } from '../db.js';
import { errorNameOf, logEvent } from '../structured-log.js';
import type { AppStoreApiClient } from './api-client.js';
import type { AppStoreConfig } from './config.js';
import { AppStorePurchaseError, type AppStoreVerifier } from './verifier.js';

/** What the platform needs to take App Store purchases; absent when the capability is off. */
export interface AppStorePurchaseOptions {
  config: AppStoreConfig;
  verifier: AppStoreVerifier;
  apiClient: AppStoreApiClient;
}

export interface AppStoreRouteContext {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  resolveClerkUserId: (c: Context) => Promise<string | null>;
  canPurchaseInApp: (clerkUserId: string) => Promise<boolean>;
  /** The credit flag, checked on top of `canPurchaseInApp` for credit packs only. */
  canPurchaseCreditInApp: (clerkUserId: string) => Promise<boolean>;
  purchases: AppStorePurchaseOptions;
  credit?: Pick<AiFundedPolicyRepository, 'grantCreditInTransaction' | 'getCheckoutFundingSummary'>;
  fundedModelProbes?: FundedModelProbeService;
}

const STATUS_BY_CODE: Record<MatrixAppStoreErrorCode, 400 | 409 | 429 | 503> = {
  unavailable: 503,
  capacity_unavailable: 409,
  billed_elsewhere: 409,
  billed_by_app_store: 409,
  free_upgrade_unavailable: 409,
  linked_to_another_account: 409,
  invalid_purchase: 400,
  rate_limited: 429,
  purchase_in_progress: 409,
};

/** Generic codes only: Apple, JWS, Postgres and Zod details stay in server logs. */
export function appStoreRefusal(c: Context, code: MatrixAppStoreErrorCode) {
  return c.json({ error: 'Purchase unavailable', code }, STATUS_BY_CODE[code]);
}

/** The owner and parsed body, or the response that ends the request. */
export async function readAppStoreRequest<T>(
  ctx: AppStoreRouteContext,
  c: Context,
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
): Promise<{ owner: string; body: T } | Response> {
  const owner = await ctx.resolveClerkUserId(c);
  if (!owner) return c.json({ error: 'Unauthorized' }, 401);
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return c.json({ error: 'Invalid request' }, 400);
    throw err;
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? { owner, body: parsed.data } : c.json({ error: 'Invalid request' }, 400);
}

/** Maps a failure to its generic answer; anything unexpected is logged and answered `unavailable`. */
export function appStoreFailure(c: Context, route: string, err: unknown) {
  if (err instanceof AppStorePurchaseError) return appStoreRefusal(c, err.code);
  logEvent('ERROR', 'app_store.route_failed', { route, errorName: errorNameOf(err) });
  return appStoreRefusal(c, 'unavailable');
}
