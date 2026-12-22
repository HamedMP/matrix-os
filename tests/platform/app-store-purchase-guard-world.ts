import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { vi } from 'vitest';
import { createAppStoreApiClient, importAppStoreApiKey } from '../../packages/platform/src/app-store/api-client.js';
import type { AppStoreConfig } from '../../packages/platform/src/app-store/config.js';
import { ensureAppStoreAccountToken } from '../../packages/platform/src/app-store/store.js';
import { createAppStoreVerifier } from '../../packages/platform/src/app-store/verifier.js';
import { getRuntimeAccessDecision } from '../../packages/platform/src/billing.js';
import { resolveEffectiveBillingEntitlementForSlot } from '../../packages/platform/src/billing-entitlement-resolver.js';
import { createBillingRoutes, type StripeBillingClient } from '../../packages/platform/src/billing-routes.js';
import { upsertBillingEntitlement, type PlatformDB } from '../../packages/platform/src/db.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import { createFreeRuntimeProvisioner } from '../../packages/platform/src/free-tier/provision-free-runtime.js';
import { addFreeTierInvite } from '../../packages/platform/src/free-tier/invites.js';
import {
  signAppStoreJws,
  TEST_APP_APPLE_ID,
  TEST_BUNDLE_ID,
  TEST_ROOT_DER,
  transactionPayload,
} from './app-store-test-chain.js';

/**
 * One platform selling App Store plans, for the purchase guards (spec 2796):
 * the real purchase routes, Apple's webhook and Free admission on one
 * database. Apple's server API is faked at its HTTP boundary; support pages
 * are read from the structured log.
 */

export const OWNER = 'user_appstorebuyer';
export const NOW = new Date('2026-12-14T12:00:00.000Z');
export const HOUR = 60 * 60 * 1000;
export const BUILDER = 'com.matrixos.mobile.plan.builder.monthly';
const at = (offsetMs = 0) => NOW.getTime() + offsetMs;

const unusedStripe = new Proxy({ apiTimeoutMs: 10_000 }, {
  get(target, key) {
    if (key in target) return target[key as keyof typeof target];
    return () => { throw new Error('stripe must not be called'); };
  },
}) as unknown as StripeBillingClient;

export type PurchaseGuardWorld = Awaited<ReturnType<typeof createPurchaseGuardWorld>>;

export async function createPurchaseGuardWorld(db: PlatformDB) {
  const world = { clock: NOW, env: { STRIPE_PRICE_MATRIX_STARTER_MONTHLY: 'price_starter' } as NodeJS.ProcessEnv };
  const apple = {
    /** Apple's current state per original transaction, answered by the Server API. */
    subscriptions: new Map<string, Record<string, unknown>>(),
    tokenUpdates: [] as string[],
  };
  const logs: Array<Record<string, unknown>> = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    const line = String(chunk);
    if (line.startsWith('{"severity"')) logs.push(JSON.parse(line) as Record<string, unknown>);
    return true;
  });

  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
    .export({ type: 'pkcs8', format: 'pem' }).toString();
  const apiKey = { privateKeyPem: key, keyId: 'ABC123DEF4', issuerId: '57246542-96fe-1a63-e053-0824d011072a' };
  const config: AppStoreConfig = {
    bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID, apiKey,
    sandboxAllowlist: new Set<string>(), allowXcodeEnvironment: false,
  };
  const signingKey = await importAppStoreApiKey(key);

  async function fakeApple(url: string | URL | Request, init?: RequestInit): Promise<Response> {
    const { pathname } = new URL(String(url));
    if (init?.method === 'PUT' && pathname.endsWith('/appAccountToken')) {
      apple.tokenUpdates.push(pathname);
      return new Response(null, { status: 200 });
    }
    const subscription = pathname.match(/^\/inApps\/v1\/subscriptions\/(\d+)$/);
    const state = subscription ? apple.subscriptions.get(subscription[1]!) : undefined;
    if (!subscription || !state) return new Response(null, { status: 404 });
    return Response.json({
      environment: 'Production', bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID,
      data: [{ subscriptionGroupIdentifier: '21500000', lastTransactions: [{
        originalTransactionId: subscription[1], status: 1,
        signedTransactionInfo: await signAppStoreJws(state),
        signedRenewalInfo: await signAppStoreJws({
          originalTransactionId: subscription[1], productId: state.productId, autoRenewProductId: state.productId,
          autoRenewStatus: 1, environment: 'Production', signedDate: at(), renewalDate: at(30 * 24 * HOUR),
        }),
      }] }],
    });
  }

  /** One platform instance; tests that race build two on one database. */
  function platformInstance() {
    let caller = OWNER;
    const billing = new Hono();
    billing.route('/billing', createBillingRoutes({
      db,
      stripe: unusedStripe,
      env: world.env,
      resolveClerkUserId: async () => caller,
      now: () => world.clock,
      appStore: {
        canPurchaseInApp: async () => true,
        canPurchaseCreditInApp: async () => true,
        purchases: {
          config,
          verifier: createAppStoreVerifier({
            rootCertificates: [TEST_ROOT_DER], bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID,
            allowXcodeEnvironment: false, enableOnlineChecks: false,
          }),
          apiClient: createAppStoreApiClient({
            signingKey, keyId: apiKey.keyId, issuerId: apiKey.issuerId, bundleId: TEST_BUNDLE_ID, fetch: fakeApple,
          }),
        },
      },
    }));
    async function post(path: string, body: unknown, as = OWNER) {
      caller = as;
      const response = await billing.request(`/billing${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    }
    return { post };
  }

  const main = platformInstance();
  const tokenOf = (owner = OWNER) => ensureAppStoreAccountToken(db, owner, NOW);

  /** Apple holds this purchase and announces it (SUBSCRIBED), before the app posts it. */
  async function appleAnnounces(transaction: Record<string, unknown>) {
    apple.subscriptions.set(String(transaction.originalTransactionId), transaction);
    const signedPayload = await signAppStoreJws({
      notificationType: 'SUBSCRIBED', subtype: 'INITIAL_BUY', notificationUUID: randomUUID(), version: '2.0', signedDate: at(),
      data: {
        environment: 'Production', bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID, bundleVersion: '42',
        signedTransactionInfo: await signAppStoreJws(transaction),
      },
    });
    const response = await new Hono().route('/billing', createBillingRoutes({
      db, stripe: unusedStripe, env: world.env, now: () => world.clock,
      resolveClerkUserId: async () => { throw new Error('Apple sends no session'); },
      appStore: {
        canPurchaseInApp: async () => true,
        purchases: {
          config,
          verifier: createAppStoreVerifier({
            rootCertificates: [TEST_ROOT_DER], bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID,
            allowXcodeEnvironment: false, enableOnlineChecks: false,
          }),
          apiClient: createAppStoreApiClient({
            signingKey, keyId: apiKey.keyId, issuerId: apiKey.issuerId, bundleId: TEST_BUNDLE_ID, fetch: fakeApple,
          }),
        },
      },
    })).request('/billing/webhooks/app-store', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ signedPayload }),
    });
    return response.status;
  }

  /** Free admission as the journey and `POST /free/provision` run it; metal is never reached in these tests. */
  function freeAdmission() {
    return createFreeRuntimeProvisioner({
      db, config: { maxRuntimes: 10, inviteRequired: true }, env: {}, now: () => world.clock,
      metal: { provision: async () => ({ error: 'unavailable' as const }) } as never,
    });
  }

  return {
    ...world,
    get clock() { return world.clock; },
    set clock(value: Date) { world.clock = value; },
    apple,
    platformInstance,
    post: main.post,
    tokenOf,
    appleAnnounces,
    freeAdmission,
    inviteToFree: (owner = OWNER) => addFreeTierInvite(db, { clerkUserId: owner, invitedBy: 'ops' }),
    /** The owner runs a free computer (spec 2691); free-to-paid upgrade does not exist yet. */
    joinFreePlan: (owner = OWNER) => upsertBillingEntitlement(db, buildFreeEntitlement(owner, NOW)),
    /** The free computer is gone and its entitlement with it. */
    leaveFreePlan: (owner = OWNER) => db.executor.deleteFrom('billing_entitlements').where('clerk_user_id', '=', owner).execute(),
    /** An App Store plan purchase signed by Apple, for the owner's token unless one is given. */
    purchase: async (overrides: Record<string, unknown> = {}) => signAppStoreJws(transactionPayload({
      appAccountToken: await tokenOf(), ...overrides,
    })),
    intent: (overrides: Record<string, unknown> = {}, as = OWNER) => main.post('/app-store/intents', {
      kind: 'plan', planSlug: 'matrix_builder', regionSlug: 'region_hel1', ...overrides,
    }, as),
    intents: () => db.executor.selectFrom('app_store_purchase_intents')
      .select(['intent_id', 'status', 'region_slug', 'transaction_id']).orderBy('created_at').execute(),
    transactions: () => db.executor.selectFrom('app_store_transactions')
      .select(['transaction_id', 'outcome']).orderBy('transaction_id').execute(),
    subscriptions: () => db.executor.selectFrom('app_store_subscriptions')
      .select(['original_transaction_id', 'clerk_user_id', 'region_slug']).orderBy('original_transaction_id').execute(),
    subscriptionRegion: async (originalTransactionId = '2000000900000001') => (await db.executor
      .selectFrom('app_store_subscriptions').select('region_slug')
      .where('original_transaction_id', '=', originalTransactionId).executeTakeFirst())?.region_slug,
    access: async (owner = OWNER) => getRuntimeAccessDecision(
      await resolveEffectiveBillingEntitlementForSlot(db, owner, world.clock, 'primary', world.env), world.clock,
    ).runtimeProxyAllowed,
    /** Support pages logged so far. */
    pages: () => logs.filter((line) => line.alert === 'support').map((line) => line.event),
  };
}
