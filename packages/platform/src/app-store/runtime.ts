import type { AiFundedPolicyRepository } from '../ai-funded-policy-repository.js';
import type { PlatformDB } from '../db.js';
import { PLATFORM_FEATURE_FLAGS, resolveRuntimeSwitch, type ServerFeatureFlags } from '../feature-flags/server-flags.js';
import { errorNameOf, logEvent } from '../structured-log.js';
import { createAppStoreApiClient, importAppStoreApiKey } from './api-client.js';
import { appleRootCertificates } from './apple-root-certificate.js';
import { loadAppStoreConfig } from './config.js';
import { runAppStoreJobIfDue } from './job-schedule.js';
import { reconcileAppStoreSubscriptions, runDailyAppStoreJob, type AppStoreWorkerContext } from './reconciler.js';
import type { AppStoreBillingOptions } from './routes.js';
import { sweepAppStoreRows } from './store.js';
import { createAppStoreVerifier } from './verifier.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** How often a worker checks which jobs are due; also shortly after it starts. */
const CHECK_INTERVAL_MS = 5 * 60 * 1000;
const FIRST_CHECK_DELAY_MS = 30 * 1000;

export interface AppStoreRuntime {
  /** Passed to the billing routes; undefined when the capability is off. */
  billing: AppStoreBillingOptions | undefined;
  shutdown(): Promise<void>;
}

/**
 * Builds App Store purchases once at startup (spec 2796): config and the API
 * key (either one invalid throws and fails startup), the verifier over Apple's
 * root, the API client, the per-owner rollout switch, the hourly sweeper and
 * reconciler, and the daily job. Workers restart more often than a day, so
 * when a job is due is read from Postgres (`runAppStoreJobIfDue`), checked
 * soon after startup and every few minutes; a check never overlaps the one
 * before it.
 */
export async function createAppStoreRuntime(options: {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  featureFlags: ServerFeatureFlags | undefined;
  backgroundWorkersEnabled: boolean;
  credit?: Pick<AiFundedPolicyRepository, 'grantCreditInTransaction'>;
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

  const timers: Array<ReturnType<typeof setTimeout>> = [];
  let stopped = false;
  if (options.backgroundWorkersEnabled) {
    const worker: AppStoreWorkerContext = {
      db: options.db, env: options.env, now: () => new Date(), purchases: { config, verifier, apiClient },
      ...(options.credit ? { credit: options.credit } : {}),
    };
    const jobs = [
      { name: 'sweep' as const, periodMs: HOUR_MS, run: () => sweepAppStoreRows(options.db, new Date()) },
      { name: 'reconcile' as const, periodMs: HOUR_MS, run: () => reconcileAppStoreSubscriptions(worker) },
      { name: 'daily' as const, periodMs: DAY_MS, run: () => runDailyAppStoreJob(worker) },
    ];
    let checking = false;
    const check = () => {
      if (checking || stopped) return;
      checking = true;
      (async () => {
        for (const job of jobs) {
          if (stopped) return;
          await runAppStoreJobIfDue(options.db, job, new Date());
        }
      })().catch((err: unknown) => {
        logEvent('ERROR', 'app_store.job_check_failed', { errorName: errorNameOf(err) });
      }).finally(() => { checking = false; });
    };
    const first = setTimeout(check, FIRST_CHECK_DELAY_MS);
    const interval = setInterval(check, CHECK_INTERVAL_MS);
    first.unref();
    interval.unref();
    timers.push(first, interval);
  }
  return {
    billing,
    async shutdown() {
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
    },
  };
}
