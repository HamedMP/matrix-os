import type { PlatformDB } from '../db.js';
import { PLATFORM_FEATURE_FLAGS, resolveRuntimeSwitch, type ServerFeatureFlags } from '../feature-flags/server-flags.js';
import { errorNameOf, logEvent } from '../structured-log.js';
import { createAppStoreApiClient, importAppStoreApiKey } from './api-client.js';
import { appleRootCertificates } from './apple-root-certificate.js';
import { loadAppStoreConfig } from './config.js';
import type { AppStoreBillingOptions } from './routes.js';
import { sweepAppStoreRows } from './store.js';
import { createAppStoreVerifier } from './verifier.js';

const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

export interface AppStoreRuntime {
  /** Passed to the billing routes; undefined when the capability is off. */
  billing: AppStoreBillingOptions | undefined;
  shutdown(): Promise<void>;
}

/**
 * Builds App Store purchases once at startup (spec 2796): config and the API
 * key (either one invalid throws and fails startup), the verifier over Apple's
 * root, the API client, the per-owner rollout switch, and the hourly sweeper.
 */
export async function createAppStoreRuntime(options: {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  featureFlags: ServerFeatureFlags | undefined;
  backgroundWorkersEnabled: boolean;
}): Promise<AppStoreRuntime> {
  const config = loadAppStoreConfig(options.env);
  if (!config) return { billing: undefined, shutdown: async () => {} };
  const signingKey = await importAppStoreApiKey(config.apiKey.privateKeyPem);
  const verifier = createAppStoreVerifier({
    rootCertificates: appleRootCertificates(),
    bundleId: config.bundleId,
    appAppleId: config.appAppleId,
    allowXcodeEnvironment: config.allowXcodeEnvironment,
  });
  const apiClient = createAppStoreApiClient({
    signingKey, keyId: config.apiKey.keyId, issuerId: config.apiKey.issuerId, bundleId: config.bundleId,
  });
  const appStorePurchases = { flag: PLATFORM_FEATURE_FLAGS.appStorePurchases, whenUnconfigured: false, whenUnknown: false };
  const appStoreCreditPurchases = { flag: PLATFORM_FEATURE_FLAGS.appStoreCreditPurchases, whenUnconfigured: false, whenUnknown: false };
  const billing: AppStoreBillingOptions = {
    canPurchaseInApp: (clerkUserId) => resolveRuntimeSwitch(options.featureFlags, appStorePurchases, { distinctId: clerkUserId }),
    canPurchaseCreditInApp: (clerkUserId) => resolveRuntimeSwitch(options.featureFlags, appStoreCreditPurchases, { distinctId: clerkUserId }),
    purchases: { config, verifier, apiClient },
  };

  let sweeper: ReturnType<typeof setInterval> | undefined;
  if (options.backgroundWorkersEnabled) {
    sweeper = setInterval(() => {
      sweepAppStoreRows(options.db, new Date()).catch((err: unknown) => {
        logEvent('ERROR', 'app_store.sweep_failed', { errorName: errorNameOf(err) });
      });
    }, SWEEP_INTERVAL_MS);
    sweeper.unref();
  }
  return {
    billing,
    async shutdown() {
      if (sweeper) clearInterval(sweeper);
    },
  };
}
