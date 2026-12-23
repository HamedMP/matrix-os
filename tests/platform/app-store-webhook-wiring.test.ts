import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStoreApiClient, importAppStoreApiKey } from '../../packages/platform/src/app-store/api-client.js';
import { ensureAppStoreAccountToken } from '../../packages/platform/src/app-store/store.js';
import { createAppStoreVerifier } from '../../packages/platform/src/app-store/verifier.js';
import { getBillingEntitlement, type PlatformDB } from '../../packages/platform/src/db.js';
import { createApp } from '../../packages/platform/src/main.js';
import { signAppStoreJws, TEST_APP_APPLE_ID, TEST_BUNDLE_ID, TEST_ROOT_DER, transactionPayload } from './app-store-test-chain.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';
import { stubOrchestrator } from './proxy-routing-test-utils.js';

/**
 * Apple's server notifications through the platform app itself (spec 2796),
 * not the billing routes alone. Faults detected: the webhook mounted behind
 * the session check every other billing POST passes (Apple sends no session),
 * or not mounted at all, while the app's own App Store routes still need one.
 */

const OWNER = 'user_appstorewired';
const BUILDER = 'com.matrixos.mobile.plan.builder.monthly';
const NOW = Date.parse('2026-12-14T12:00:00.000Z');

describe('App Store webhook wiring', () => {
  let db: PlatformDB;
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await destroyTestPlatformDb(db);
  });

  it('applies a notification Apple posts to the platform with no session, and keeps the app routes behind one', async () => {
    const token = await ensureAppStoreAccountToken(db, OWNER, new Date(NOW));
    const transaction = transactionPayload({ appAccountToken: token });
    const otid = String(transaction.originalTransactionId);
    const apple = vi.fn(async () => Response.json({
      environment: 'Production', bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID,
      data: [{ subscriptionGroupIdentifier: '21500000', lastTransactions: [{
        originalTransactionId: otid, status: 1,
        signedTransactionInfo: await signAppStoreJws(transaction),
        signedRenewalInfo: await signAppStoreJws({
          originalTransactionId: otid, productId: BUILDER, autoRenewProductId: BUILDER, autoRenewStatus: 1,
          environment: 'Production', signedDate: NOW, recentSubscriptionStartDate: NOW, renewalDate: transaction.expiresDate,
        }),
      }] }],
    }));
    const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const apiKey = { privateKeyPem: key, keyId: 'ABC123DEF4', issuerId: '57246542-96fe-1a63-e053-0824d011072a' };
    const app = createApp({
      db, env: {}, orchestrator: stubOrchestrator(),
      appStore: {
        canPurchaseInApp: async () => true,
        purchases: {
          config: { bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID, apiKey, sandboxAllowlist: new Set(), allowXcodeEnvironment: false },
          verifier: createAppStoreVerifier({
            rootCertificates: [TEST_ROOT_DER], bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID,
            allowXcodeEnvironment: false, enableOnlineChecks: false,
          }),
          apiClient: createAppStoreApiClient({
            signingKey: await importAppStoreApiKey(key), keyId: apiKey.keyId, issuerId: apiKey.issuerId, bundleId: TEST_BUNDLE_ID, fetch: apple,
          }),
        },
      },
    });

    const signedPayload = await signAppStoreJws({
      notificationType: 'SUBSCRIBED', subtype: 'INITIAL_BUY', notificationUUID: randomUUID(), version: '2.0', signedDate: NOW,
      data: {
        environment: 'Production', bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID, bundleVersion: '42',
        signedTransactionInfo: await signAppStoreJws(transaction),
      },
    });
    const response = await app.request('/billing/webhooks/app-store', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ signedPayload }),
    });
    expect(response.status).toBe(200);
    expect(apple).toHaveBeenCalledTimes(1);
    expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'app_store', appStoreOriginalTransactionId: otid });

    const unsigned = await app.request('/billing/app-store/transactions', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ signedTransaction: 'x' }),
    });
    expect(unsigned.status).toBe(401);
  });
});
