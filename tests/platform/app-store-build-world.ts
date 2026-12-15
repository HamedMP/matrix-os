import { generateKeyPairSync } from 'node:crypto';
import { Hono } from 'hono';
import { expect } from 'vitest';
import { createAppStoreApiClient, importAppStoreApiKey } from '../../packages/platform/src/app-store/api-client.js';
import { subscriptionStateFromTransaction } from '../../packages/platform/src/app-store/apple-state.js';
import type { AppStoreConfig } from '../../packages/platform/src/app-store/config.js';
import { ensureAppStoreAccountToken, lockAppStoreOwner } from '../../packages/platform/src/app-store/store.js';
import { applyAppleSubscriptionState } from '../../packages/platform/src/app-store/subscription-state.js';
import { transactionWithPages } from '../../packages/platform/src/app-store/support-pages.js';
import { createAppStoreVerifier } from '../../packages/platform/src/app-store/verifier.js';
import { createBillingRoutes, type StripeBillingClient } from '../../packages/platform/src/billing-routes.js';
import { loadRuntimeCatalog } from '../../packages/platform/src/billing.js';
import { hashRegistrationToken } from '../../packages/platform/src/customer-vps-auth.js';
import { createCustomerVpsService } from '../../packages/platform/src/customer-vps.js';
import {
  listNonDeletedUserMachinesByClerkId,
  promoteHostBundleChannel,
  upsertHostBundleRelease,
  type PlatformDB,
} from '../../packages/platform/src/db.js';
import { createJourneyProvisioner } from '../../packages/platform/src/journey-provisioning.js';
import { createJourneyRoutes } from '../../packages/platform/src/journey-routes.js';
import { resolveEffectiveBillingEntitlement } from '../../packages/platform/src/runtime-entitlement.js';
import {
  signAppStoreJws,
  TEST_APP_APPLE_ID,
  TEST_BUNDLE_ID,
  TEST_ROOT_DER,
  transactionPayload,
} from './app-store-test-chain.js';
import { createMockCustomerVpsSystemStore, createMockHetznerClient } from './customer-vps-fixtures.js';
import { createTestConfig } from './customer-vps-service-test-helper.js';

/**
 * A platform that sells App Store plans and builds the computers they pay
 * for (spec 2796): the real purchase routes, journey routes, journey
 * provisioner and customer VPS service on one database. Apple's server API
 * and Hetzner are faked at their boundaries, and the build job is queued but
 * not run.
 */

export const OWNER = 'user_appstore_buyer';
export const NOW = new Date('2026-12-14T12:00:00.000Z');
export const DAY = 24 * 60 * 60 * 1000;
const APP_ORIGIN = 'https://app.matrix-os.com';
const STARTER = 'com.matrixos.mobile.plan.starter.monthly';
const BUNDLE_VERSION = 'matrix-os-host-2026.12.13-1';

const unusedStripe = new Proxy({ apiTimeoutMs: 10_000 }, {
  get(target, key) {
    if (key in target) return target[key as keyof typeof target];
    return () => { throw new Error('stripe must not be called'); };
  },
}) as unknown as StripeBillingClient;

export type AppStoreBuildWorld = Awaited<ReturnType<typeof createAppStoreBuildWorld>>;

export async function createAppStoreBuildWorld(db: PlatformDB) {
  let caller = OWNER;
  const world = { clock: NOW, env: {} as NodeJS.ProcessEnv };
  await upsertHostBundleRelease(db, {
    version: BUNDLE_VERSION, gitCommit: '1234567', buildTime: NOW.toISOString(),
    bundleKey: `system-bundles/${BUNDLE_VERSION}/matrix-host-bundle.tar.gz`, checksumKey: null,
    sha256: 'c'.repeat(64), size: 100, createdAt: NOW.toISOString(),
  });
  await promoteHostBundleChannel(db, 'stable', BUNDLE_VERSION, NOW.toISOString());

  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
    .export({ type: 'pkcs8', format: 'pem' }).toString();
  const apiKey = { privateKeyPem: key, keyId: 'ABC123DEF4', issuerId: '57246542-96fe-1a63-e053-0824d011072a' };
  const config: AppStoreConfig = {
    bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID, apiKey,
    sandboxAllowlist: new Set<string>(), allowXcodeEnvironment: false,
  };
  const billing = new Hono();
  billing.route('/billing', createBillingRoutes({
    db,
    stripe: unusedStripe,
    env: world.env,
    resolveClerkUserId: async () => caller,
    now: () => world.clock,
    appStore: {
      canPurchaseInApp: async () => true,
      purchases: {
        config,
        verifier: createAppStoreVerifier({
          rootCertificates: [TEST_ROOT_DER], bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID,
          allowXcodeEnvironment: false, enableOnlineChecks: false,
        }),
        apiClient: createAppStoreApiClient({
          signingKey: await importAppStoreApiKey(key),
          keyId: apiKey.keyId,
          issuerId: apiKey.issuerId,
          bundleId: TEST_BUNDLE_ID,
          fetch: async () => new Response(null, { status: 200 }),
        }),
      },
    },
  }));

  /** One platform instance: its own customer VPS service and journey routes, on the shared database. */
  function platformInstance() {
    const hetzner = createMockHetznerClient();
    const customerVpsService = createCustomerVpsService({
      db,
      config: createTestConfig(),
      hetzner,
      systemStore: createMockCustomerVpsSystemStore(),
      tokenFactory: () => ({
        token: 'registration-token', hash: hashRegistrationToken('registration-token'), expiresAt: '2099-01-01T00:00:00.000Z',
      }),
      postgresPasswordFactory: () => 'postgres-secret',
      now: () => world.clock,
      scheduleProvisioningDispatch: () => {},
      resolveBillingEntitlement: (billingDb, clerkUserId, runtimeSlot) =>
        resolveEffectiveBillingEntitlement(billingDb, clerkUserId, world.clock, runtimeSlot, world.env),
    });
    const provisionRuntime = createJourneyProvisioner({
      db,
      appEnv: world.env,
      customerVpsService,
      stripeBillingEntitlementsEnabled: () => true,
      resolveEffectiveBillingEntitlement: (routeDb, clerkUserId, at, runtimeSlot) =>
        resolveEffectiveBillingEntitlement(routeDb, clerkUserId, at, runtimeSlot, world.env),
      selectProvisionIdentityForClerkUser: async (_db, userId) => ({ handle: userId.replace(/_/g, '-'), displayName: 'Owner' }),
      ensureProvisionedPlatformUser: async () => {},
    });
    const journeyRoutes = createJourneyRoutes({
      db, resolveUserId: async () => caller, provisionRuntime, appOrigin: APP_ORIGIN, env: world.env,
      maxProvisionAttempts: 3, now: () => world.clock,
    });
    return { journeyRoutes, customerVpsService, hetzner };
  }

  async function post(path: string, body: unknown, as = OWNER) {
    caller = as;
    const response = await billing.request(`/billing${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  }

  async function journey(app: Hono, as = OWNER) {
    caller = as;
    return (await (await app.request('/api/journey')).json()) as { phase: string; nextAction: { kind: string } };
  }

  async function retry(app: Hono, as = OWNER) {
    caller = as;
    const response = await app.request('/api/journey/retry-provision', { method: 'POST', body: '{}' });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  }

  /** Buys Starter as the app does: an intent naming the region first, unless the purchase arrives without one. */
  async function buyStarter(regionSlug: string | null, overrides: Record<string, unknown> = {}, as = OWNER, tokenOwner = OWNER) {
    let intentId: unknown;
    if (regionSlug) {
      const intent = await post('/app-store/intents', { kind: 'plan', planSlug: 'matrix_starter', regionSlug }, as);
      expect(intent.status).toBe(201);
      intentId = intent.body.intentId;
    }
    const signedTransaction = await signAppStoreJws(transactionPayload({
      productId: STARTER, appAccountToken: await ensureAppStoreAccountToken(db, tokenOwner, NOW), ...overrides,
    }));
    return post('/app-store/transactions', { signedTransaction, ...(intentId ? { intentId } : {}) }, as);
  }

  /** Records what Apple says of a subscription (a notification or a status check) at `at`. */
  async function applyFromApple(overrides: Record<string, unknown>, { owner = OWNER, at = world.clock } = {}) {
    const verifier = createAppStoreVerifier({
      rootCertificates: [TEST_ROOT_DER], bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID,
      allowXcodeEnvironment: false, enableOnlineChecks: false,
    });
    const transaction = await verifier.verifyTransaction(await signAppStoreJws(transactionPayload({
      appAccountToken: await ensureAppStoreAccountToken(db, owner, NOW), ...overrides,
    })));
    await transactionWithPages(db, async (trx, pages) => {
      await lockAppStoreOwner(trx, owner);
      await applyAppleSubscriptionState(trx, {
        clerkUserId: owner, state: subscriptionStateFromTransaction(transaction, at), runtimeCatalog: loadRuntimeCatalog(world.env), pages, now: at,
      });
    });
  }

  const machines = (owner = OWNER) => listNonDeletedUserMachinesByClerkId(db, owner);

  return Object.assign(world, { config, platformInstance, post, journey, retry, buyStarter, applyFromApple, machines });
}
