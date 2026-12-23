import { createPrivateKey } from 'node:crypto';
import { MATRIX_APP_STORE_APP_APPLE_ID, MATRIX_APP_STORE_BUNDLE_ID } from '@matrix-os/contracts';
import { z } from 'zod/v4';
import { logEvent } from '../structured-log.js';

/**
 * App Store purchases (spec 2796): the capability, the In-App Purchase API key,
 * and the sandbox allowlist of dedicated test accounts. The rollout flags are
 * separate (PostHog `app-store-purchases`, and `app-store-credit-purchases` for
 * credit packs); the effective state is the capability AND the flags.
 */
export class AppStoreConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AppStoreConfigError';
  }
}

export interface AppStoreConfig {
  bundleId: string;
  appAppleId: number;
  apiKey: { privateKeyPem: string; keyId: string; issuerId: string };
  /** Test-only accounts: the only owners whose Sandbox purchases are fulfilled. */
  sandboxAllowlist: ReadonlySet<string>;
  /** Accept Xcode StoreKit test purchases, which nobody signs. Local platforms only. */
  allowXcodeEnvironment: boolean;
}

const MAX_SANDBOX_ACCOUNTS = 50;
const ClerkUserIdSchema = z.string().regex(/^user_[A-Za-z0-9_]{1,64}$/);

const EnvSchema = z.object({
  APP_STORE_SERVER_API_KEY: z.string().min(1).max(4096)
    .transform((value) => value.replace(/\\n/g, '\n').trim())
    .refine((pem) => {
      try {
        return createPrivateKey(pem).asymmetricKeyType === 'ec';
      } catch (err: unknown) {
        if (err instanceof Error) return false;
        throw err;
      }
    }),
  APP_STORE_SERVER_KEY_ID: z.string().regex(/^[A-Z0-9]{10}$/),
  // UUID-shaped, but Apple's issuer IDs are not always RFC 4122 variants.
  APP_STORE_ISSUER_ID: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
  APP_STORE_SANDBOX_ALLOWLIST: z.string().max(4096).optional()
    .transform((value) => (value ?? '').split(',').map((entry) => entry.trim()).filter(Boolean))
    .pipe(z.array(ClerkUserIdSchema).max(MAX_SANDBOX_ACCOUNTS)),
});

/** Null when the capability is off; throws when it is on but its config is invalid. */
export function loadAppStoreConfig(env: NodeJS.ProcessEnv): AppStoreConfig | null {
  if (env.APP_STORE_PURCHASES_ENABLED !== 'true') return null;
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))].join(', ');
    throw new AppStoreConfigError(`App Store purchases are enabled but misconfigured: ${fields}`);
  }
  const xcodeRequested = env.APP_STORE_ALLOW_XCODE_ENVIRONMENT === '1';
  const production = env.NODE_ENV === 'production';
  if (xcodeRequested && production) {
    logEvent('ERROR', 'app_store.xcode_environment_refused_in_production', {});
  }
  return {
    bundleId: MATRIX_APP_STORE_BUNDLE_ID,
    appAppleId: MATRIX_APP_STORE_APP_APPLE_ID,
    apiKey: {
      privateKeyPem: parsed.data.APP_STORE_SERVER_API_KEY,
      keyId: parsed.data.APP_STORE_SERVER_KEY_ID,
      issuerId: parsed.data.APP_STORE_ISSUER_ID,
    },
    sandboxAllowlist: new Set(parsed.data.APP_STORE_SANDBOX_ALLOWLIST),
    allowXcodeEnvironment: xcodeRequested && !production,
  };
}
