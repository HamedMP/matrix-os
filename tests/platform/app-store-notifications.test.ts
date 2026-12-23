import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eraseOwnerPlatformData } from '../../packages/platform/src/account-deletion/cleanup-data.js';
import { AccountDeletionRepository } from '../../packages/platform/src/account-deletion/repository.js';
import { createAiFundedPolicyRepository } from '../../packages/platform/src/ai-funded-policy-repository.js';
import { createAppStoreApiClient, importAppStoreApiKey } from '../../packages/platform/src/app-store/api-client.js';
import type { AppStoreConfig } from '../../packages/platform/src/app-store/config.js';
import { reconcileAppStoreSubscriptions, runDailyAppStoreJob } from '../../packages/platform/src/app-store/reconciler.js';
import type { AppStorePurchaseOptions } from '../../packages/platform/src/app-store/routes.js';
import { ensureAppStoreAccountToken } from '../../packages/platform/src/app-store/store.js';
import { createAppStoreVerifier } from '../../packages/platform/src/app-store/verifier.js';
import { deriveAppStoreEntitlement } from '../../packages/platform/src/app-store/fulfillment.js';
import { getRuntimeAccessDecision, loadRuntimeCatalog, type BillingEntitlement } from '../../packages/platform/src/billing.js';
import { resolveEffectiveBillingEntitlementForSlot } from '../../packages/platform/src/billing-entitlement-resolver.js';
import { createBillingRoutes, type StripeBillingClient } from '../../packages/platform/src/billing-routes.js';
import {
  getBillingEntitlement,
  insertUserMachine,
  upsertBillingCustomer,
  upsertBillingEntitlement,
  upsertBillingSubscription,
  type PlatformDB,
} from '../../packages/platform/src/db.js';
import { FREE_RUNTIME_SLOT } from '../../packages/platform/src/free-tier/free-entitlement.js';
import {
  enqueueCheckoutCompensation,
  freeEntitlementToRestoreAfterCompensation,
} from '../../packages/platform/src/free-tier/free-owner-compensation.js';
import {
  creditPayload,
  forgedSigningKey,
  signAppStoreJws,
  TEST_APP_APPLE_ID,
  TEST_BUNDLE_ID,
  TEST_ROOT_DER,
  transactionPayload,
} from './app-store-test-chain.js';
import { createMetalHostsRepository } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

/**
 * App Store Server Notifications V2, the reconciler and the daily job (spec
 * 2796, plan layer E2, notifications half), through the real webhook route and
 * Postgres. Apple's server API is faked at its HTTP boundary only. Faults
 * detected: a notification applied twice or for the wrong owner, an older
 * state overwriting a newer one, access that outlives expiry or a refund (or
 * ends while Apple is unreachable), a sandbox event touching a real account,
 * credit kept after a refund or taken twice, a plan that never ends because
 * Apple's last notification was lost, and App Store rows kept after deletion.
 */

const OWNER = 'user_appstore_buyer';
const OTHER = 'user_appstore_other';
const TESTER = 'user_review_fresh';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const MODEL = 'anthropic/claude-sonnet-5';
const OTID = '2000000900000001';
const BUILDER = 'com.matrixos.mobile.plan.builder.monthly';
const at = (offsetMs = 0) => NOW.getTime() + offsetMs;
const iso = (offsetMs = 0) => new Date(at(offsetMs)).toISOString();

const unusedStripe = new Proxy({ apiTimeoutMs: 10_000 }, {
  get(target, key) {
    if (key in target) return target[key as keyof typeof target];
    return () => { throw new Error('stripe must not be called'); };
  },
}) as unknown as StripeBillingClient;

type AppleStatus = 1 | 2 | 3 | 4 | 5;
interface AppleSubscription { status: AppleStatus; transaction: Record<string, unknown>; renewal: Record<string, unknown> }

function renewalPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    originalTransactionId: OTID, productId: BUILDER, autoRenewProductId: BUILDER, autoRenewStatus: 1,
    environment: 'Production', signedDate: at(), recentSubscriptionStartDate: at(-60_000), renewalDate: at(30 * DAY),
    ...overrides,
  };
}

describe('App Store notifications', () => {
  let db: PlatformDB;
  let clock = NOW;
  let canPurchase = true;
  let env: NodeJS.ProcessEnv;
  let app: Hono;
  let funded: ReturnType<typeof createAiFundedPolicyRepository>;
  let purchases: AppStorePurchaseOptions;
  let token: string;
  const apple = {
    subscriptions: new Map<string, AppleSubscription>(),
    transactions: new Map<string, Record<string, unknown>>(),
    history: [] as string[],
    historyRequests: [] as Array<Record<string, unknown>>,
    historyEndless: false,
    down: false,
    signedAt: at(),
    calls: [] as string[],
    /** Holds the next answer after it is signed, so a newer state can commit first. */
    gate: null as null | { reached: () => void; release: Promise<void> },
  };
  let logs: Array<Record<string, unknown>>;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    clock = NOW;
    canPurchase = true;
    env = { STRIPE_PRICE_MATRIX_STARTER_MONTHLY: 'price_starter' };
    Object.assign(apple, { down: false, signedAt: at(), calls: [], history: [], historyRequests: [], historyEndless: false, gate: null });
    apple.subscriptions.clear();
    apple.transactions.clear();
    logs = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      const line = String(chunk);
      if (line.startsWith('{"severity"')) logs.push(JSON.parse(line) as Record<string, unknown>);
      return true;
    });
    funded = createAiFundedPolicyRepository({ db, credentialHashSecret: 's'.repeat(32), now: () => clock });
    await funded.updateGlobalPolicy({ expectedRevision: 0, enabled: true, allowedModelIds: [MODEL] });
    const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
      .export({ type: 'pkcs8', format: 'pem' }).toString();
    const apiKey = { privateKeyPem: key, keyId: 'ABC123DEF4', issuerId: '57246542-96fe-1a63-e053-0824d011072a' };
    const config: AppStoreConfig = {
      bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID, apiKey,
      sandboxAllowlist: new Set([TESTER]), allowXcodeEnvironment: false,
    };
    purchases = {
      config,
      verifier: createAppStoreVerifier({
        rootCertificates: [TEST_ROOT_DER], bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID,
        allowXcodeEnvironment: false, enableOnlineChecks: false,
      }),
      apiClient: createAppStoreApiClient({
        signingKey: await importAppStoreApiKey(key), keyId: apiKey.keyId, issuerId: apiKey.issuerId,
        bundleId: TEST_BUNDLE_ID, fetch: fakeApple,
      }),
    };
    app = new Hono();
    app.route('/billing', createBillingRoutes({
      db, stripe: unusedStripe, env, now: () => clock,
      resolveClerkUserId: async () => { throw new Error('Apple sends no session'); },
      fundedAiRepository: funded,
      appStore: { canPurchaseInApp: async () => canPurchase, purchases },
    }));
    token = await ensureAppStoreAccountToken(db, OWNER, NOW);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await destroyTestPlatformDb(db);
  });

  /** Apple's App Store Server API: current state, signed when asked. */
  async function fakeApple(url: string | URL | Request, init?: RequestInit): Promise<Response> {
    const { pathname } = new URL(String(url));
    apple.calls.push(`${init?.method ?? 'GET'} ${pathname}`);
    if (apple.down) return new Response(null, { status: 503 });
    const subscription = pathname.match(/^\/inApps\/v1\/subscriptions\/(\d+)$/);
    if (subscription) {
      const state = apple.subscriptions.get(subscription[1]!);
      if (!state) return new Response(null, { status: 404 });
      const environment = state.transaction.environment;
      return answer({
        environment, bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID,
        data: [{ subscriptionGroupIdentifier: '21500000', lastTransactions: [{
          originalTransactionId: subscription[1], status: state.status,
          signedTransactionInfo: await signAppStoreJws({ ...state.transaction, signedDate: apple.signedAt }),
          signedRenewalInfo: await signAppStoreJws({ ...state.renewal, signedDate: apple.signedAt }),
        }] }],
      });
    }
    const transaction = pathname.match(/^\/inApps\/v1\/transactions\/(\d+)$/);
    if (transaction) {
      const payload = apple.transactions.get(transaction[1]!);
      if (!payload) return new Response(null, { status: 404 });
      return answer({ signedTransactionInfo: await signAppStoreJws({ ...payload, signedDate: apple.signedAt }) });
    }
    if (pathname === '/inApps/v1/notifications/history') {
      apple.historyRequests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({
        notificationHistory: apple.history.map((signedPayload) => ({ signedPayload })),
        ...(apple.historyEndless ? { hasMore: true, paginationToken: 'next' } : { hasMore: false }),
      });
    }
    return new Response(null, { status: 200 });
  }

  async function answer(body: unknown): Promise<Response> {
    const gate = apple.gate;
    if (gate) {
      apple.gate = null;
      gate.reached();
      await gate.release;
    }
    return Response.json(body);
  }

  /** The next answer Apple gives is read now and arrives when released. */
  function holdNextAppleAnswer() {
    let reached: () => void = () => {};
    let release: () => void = () => {};
    const reachedPromise = new Promise<void>((resolve) => { reached = resolve; });
    apple.gate = { reached, release: new Promise<void>((resolve) => { release = resolve; }) };
    return { reached: reachedPromise, release };
  }

  /** Apple holds this subscription state and then notifies about it. */
  function appleHolds(status: AppleStatus, transaction: Record<string, unknown> = {}, renewal: Record<string, unknown> = {}) {
    const payload = transactionPayload({ appAccountToken: token, ...transaction });
    apple.subscriptions.set(String(payload.originalTransactionId), {
      status, transaction: payload, renewal: renewalPayload({ originalTransactionId: payload.originalTransactionId, environment: payload.environment, ...renewal }),
    });
    return payload;
  }

  async function notification(type: string, transaction: Record<string, unknown> | null, options: {
    subtype?: string; uuid?: string; environment?: string; signedDate?: number;
  } = {}) {
    const environment = options.environment ?? (transaction?.environment as string | undefined) ?? 'Production';
    return signAppStoreJws({
      notificationType: type, ...(options.subtype ? { subtype: options.subtype } : {}),
      notificationUUID: options.uuid ?? randomUUID(), version: '2.0', signedDate: options.signedDate ?? at(),
      data: {
        environment, bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID, bundleVersion: '42',
        ...(transaction ? { signedTransactionInfo: await signAppStoreJws(transaction) } : {}),
      },
    });
  }

  async function deliver(signedPayload: string) {
    const response = await app.request('/billing/webhooks/app-store', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ signedPayload }),
    });
    return response.status;
  }

  async function notify(type: string, transaction: Record<string, unknown> | null, options?: Parameters<typeof notification>[2]) {
    return deliver(await notification(type, transaction, options));
  }

  const access = async (owner = OWNER) => getRuntimeAccessDecision(
    await resolveEffectiveBillingEntitlementForSlot(db, owner, clock, 'primary', env), clock).runtimeProxyAllowed;
  const outcomes = async () => (await db.executor.selectFrom('app_store_notifications')
    .select(['notification_type', 'outcome']).orderBy('received_at').execute())
    .map((row) => `${row.notification_type}:${row.outcome}`);
  const subscriptionRow = () => db.executor.selectFrom('app_store_subscriptions').selectAll()
    .where('original_transaction_id', '=', OTID).executeTakeFirst();
  const events = () => logs.map((line) => line.event);
  const worker = () => ({ db, env, now: () => clock, purchases, credit: funded });

  async function readyComputer(owner = OWNER) {
    const identity = { ownerId: owner, machineId: `machine_${owner}`, runtimeSlot: 'primary' };
    await insertUserMachine(db, {
      machineId: identity.machineId, clerkUserId: owner, handle: owner.replace(/_/g, '-'), status: 'running',
      runtimeSlot: 'primary', activationState: 'authorized', imageVersion: 'v1', provisionedAt: iso(-DAY),
    });
    await funded.setRuntimePolicy({ identity, expectedRevision: 0, enabled: true, allowedModelIds: [MODEL], monthlyBudgetMicrousd: 50_000_000, expiresAt: null });
    return identity.machineId;
  }

  it('refuses a forged or malformed notification and stores nothing', async () => {
    const transaction = appleHolds(1);
    const forged = await signAppStoreJws({
      notificationType: 'SUBSCRIBED', notificationUUID: randomUUID(), version: '2.0', signedDate: at(),
      data: { environment: 'Production', bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID, signedTransactionInfo: await signAppStoreJws(transaction) },
    }, forgedSigningKey());
    expect(await deliver(forged)).toBe(400);
    expect(await deliver('not-a-jws')).toBe(400);
    const response = await app.request('/billing/webhooks/app-store', { method: 'POST', body: '{"signedPayload":' });
    expect(response.status).toBe(400);
    expect(await outcomes()).toEqual([]);
    expect(apple.calls).toEqual([]);
    expect(await getBillingEntitlement(db, OWNER)).toBeUndefined();
  });

  it('activates a purchase from the state Apple holds, once, and the app\'s later post finds it done', async () => {
    const intent = await db.executor.insertInto('app_store_purchase_intents').values({
      intent_id: randomUUID(), clerk_user_id: OWNER, kind: 'plan', product_id: BUILDER, plan_slug: 'matrix_builder',
      region_slug: 'region_hel1', created_at: NOW, expires_at: new Date(at(DAY)),
    }).returning('intent_id').executeTakeFirstOrThrow();
    const transaction = appleHolds(1);
    const subscribed = await notification('SUBSCRIBED', transaction, { subtype: 'INITIAL_BUY' });
    expect(await deliver(subscribed)).toBe(200);
    expect(await access()).toBe(true);
    expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'app_store', planSlug: 'matrix_builder', status: 'active' });
    expect(await subscriptionRow()).toMatchObject({ clerk_user_id: OWNER, region_slug: 'region_hel1', auto_renew: true });
    expect(await db.executor.selectFrom('app_store_purchase_intents').select('status')
      .where('intent_id', '=', intent.intent_id).executeTakeFirst()).toEqual({ status: 'fulfilled' });

    const fetched = apple.calls.length;
    expect(await deliver(subscribed)).toBe(200);
    expect(apple.calls).toHaveLength(fetched);
    expect(await outcomes()).toEqual(['SUBSCRIBED:applied']);
    expect(await db.executor.selectFrom('app_store_transactions').select('transaction_id').execute()).toHaveLength(1);
  });

  it('orders the state Apple holds by the period it covers, then by when Apple signed it', async () => {
    const first = appleHolds(1, { expiresDate: at(30 * DAY) });
    expect(await notify('SUBSCRIBED', first)).toBe(200);
    // A slow fetch of the same period: Apple signed it before the state already stored.
    apple.signedAt = at(-DAY);
    appleHolds(2, { expiresDate: at(30 * DAY) });
    expect(await notify('EXPIRED', first, { subtype: 'VOLUNTARY' })).toBe(200);
    expect(await subscriptionRow()).toMatchObject({ status: 'active', expires_at: new Date(at(30 * DAY)) });
    expect(await access()).toBe(true);

    // A later period applies even though Apple signed it before the stored state.
    const renewal = appleHolds(1, { transactionId: '2000000900000002', purchaseDate: at(), expiresDate: at(60 * DAY) });
    expect(await notify('DID_RENEW', renewal)).toBe(200);
    expect(await subscriptionRow()).toMatchObject({ status: 'active', expires_at: new Date(at(60 * DAY)) });

    // The first period, signed again later by Apple, never takes the renewal back.
    apple.signedAt = at(DAY);
    appleHolds(2, { expiresDate: at(30 * DAY) });
    expect(await notify('EXPIRED', first, { subtype: 'VOLUNTARY' })).toBe(200);
    expect(await subscriptionRow()).toMatchObject({ status: 'active', expires_at: new Date(at(60 * DAY)) });
    expect(await access()).toBe(true);

    // The same period, signed later, ends access.
    appleHolds(5, { transactionId: '2000000900000002', purchaseDate: at(), expiresDate: at(60 * DAY), revocationDate: at(), revocationReason: 0 });
    expect(await notify('REFUND', renewal)).toBe(200);
    expect(await subscriptionRow()).toMatchObject({ status: 'revoked', expires_at: new Date(at(60 * DAY)) });
    expect(await access()).toBe(false);
  });

  it('moves access through renewal failure, grace, billing retry, renewal, refund and refund reversal', async () => {
    const first = appleHolds(1);
    await notify('SUBSCRIBED', first);
    appleHolds(4, {}, { gracePeriodExpiresDate: at(3 * DAY), isInBillingRetryPeriod: true });
    await notify('DID_FAIL_TO_RENEW', first, { subtype: 'GRACE_PERIOD' });
    expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ status: 'past_due', gracePeriodEndsAt: iso(3 * DAY) });
    expect(await access()).toBe(true);

    appleHolds(3, {}, { isInBillingRetryPeriod: true });
    await notify('GRACE_PERIOD_EXPIRED', first);
    expect(await access()).toBe(false);

    const renewal = appleHolds(1, { transactionId: '2000000900000002', purchaseDate: at(), expiresDate: at(60 * DAY) });
    await notify('DID_RENEW', renewal, { subtype: 'BILLING_RECOVERY' });
    expect(await access()).toBe(true);
    expect(await db.executor.selectFrom('app_store_transactions').select('transaction_id').orderBy('transaction_id').execute())
      .toEqual([{ transaction_id: OTID }, { transaction_id: '2000000900000002' }]);

    appleHolds(5, { transactionId: '2000000900000002', purchaseDate: at(), expiresDate: at(60 * DAY), revocationDate: at(), revocationReason: 0 });
    await notify('REFUND', renewal);
    expect(await access()).toBe(false);
    appleHolds(1, { transactionId: '2000000900000002', purchaseDate: at(), expiresDate: at(60 * DAY) });
    await notify('REFUND_REVERSED', renewal);
    expect(await access()).toBe(true);
    expect(await outcomes()).toEqual(['SUBSCRIBED', 'DID_FAIL_TO_RENEW', 'GRACE_PERIOD_EXPIRED', 'DID_RENEW', 'REFUND', 'REFUND_REVERSED']
      .map((type) => `${type}:applied`));
  });

  it('records auto-renew off and a downgrade for the next renewal, and applies an upgrade at once', async () => {
    const first = appleHolds(1);
    await notify('SUBSCRIBED', first);
    appleHolds(1, {}, { autoRenewStatus: 0 });
    await notify('DID_CHANGE_RENEWAL_STATUS', first, { subtype: 'AUTO_RENEW_DISABLED' });
    expect(await subscriptionRow()).toMatchObject({ auto_renew: false });

    appleHolds(1, {}, { autoRenewStatus: 1, autoRenewProductId: 'com.matrixos.mobile.plan.starter.monthly' });
    await notify('DID_CHANGE_RENEWAL_PREF', first, { subtype: 'DOWNGRADE' });
    expect(await subscriptionRow()).toMatchObject({ plan_slug: 'matrix_builder', renewal_product_id: 'com.matrixos.mobile.plan.starter.monthly' });
    expect((await getBillingEntitlement(db, OWNER))?.planSlug).toBe('matrix_builder');

    const upgrade = appleHolds(1, { transactionId: '2000000900000003', productId: 'com.matrixos.mobile.plan.max.monthly' },
      { productId: 'com.matrixos.mobile.plan.max.monthly', autoRenewProductId: 'com.matrixos.mobile.plan.max.monthly' });
    await notify('DID_CHANGE_RENEWAL_PREF', upgrade, { subtype: 'UPGRADE' });
    expect((await getBillingEntitlement(db, OWNER))?.planSlug).toBe('matrix_max');
  });

  it('stores a purchase without an owner as unclaimed until Restore claims it, then applies it', async () => {
    const tokenless = transactionPayload();
    apple.subscriptions.set(OTID, { status: 1, transaction: tokenless, renewal: renewalPayload() });
    expect(await notify('SUBSCRIBED', tokenless)).toBe(200);
    expect(await outcomes()).toEqual(['SUBSCRIBED:unclaimed']);
    expect(await subscriptionRow()).toBeUndefined();
    expect(await getBillingEntitlement(db, OWNER)).toBeUndefined();

    const restoreApp = new Hono();
    restoreApp.route('/billing', createBillingRoutes({
      db, stripe: unusedStripe, env, now: () => clock, resolveClerkUserId: async () => OWNER,
      appStore: { canPurchaseInApp: async () => true, purchases },
    }));
    const response = await restoreApp.request('/billing/app-store/restore', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ signedTransactions: [await signAppStoreJws(tokenless)], claim: true }),
    });
    expect(await response.json()).toEqual({ restored: 1, linkedElsewhere: 0, nothingFound: 0, pending: 0, notApplied: 0, unclaimed: 0 });
    expect(await outcomes()).toEqual(['SUBSCRIBED:applied']);
    expect(apple.calls).toContain(`GET /inApps/v1/subscriptions/${OTID}`);
    expect(await access()).toBe(true);
  });

  it('records, never applies, a notification whose token names another owner than the claim', async () => {
    await ensureAppStoreAccountToken(db, OTHER, NOW);
    const tokenless = transactionPayload();
    apple.subscriptions.set(OTID, { status: 1, transaction: tokenless, renewal: renewalPayload() });
    await db.executor.insertInto('app_store_subscriptions').values({
      original_transaction_id: OTID, clerk_user_id: OTHER, product_id: BUILDER, plan_slug: 'matrix_builder', status: 'active',
      expires_at: new Date(at(30 * DAY)), auto_renew: true, environment: 'Production', claimed_by: 'restore',
      last_signed_at: new Date(at(-DAY)), created_at: NOW, updated_at: NOW,
    }).execute();
    appleHolds(1);
    expect(await notify('DID_RENEW', transactionPayload({ appAccountToken: token }))).toBe(200);
    expect(await outcomes()).toEqual(['DID_RENEW:refused']);
    expect(events()).toContain('app_store.notification_owner_conflict');
    expect(await getBillingEntitlement(db, OWNER)).toBeUndefined();
    expect(await subscriptionRow()).toMatchObject({ clerk_user_id: OTHER, last_signed_at: new Date(at(-DAY)) });
  });

  it('records a second Apple ID\'s plan as refused, pages support, and keeps the first one running', async () => {
    await notify('SUBSCRIBED', appleHolds(1));
    const second = appleHolds(1, { transactionId: '2000000900000900', originalTransactionId: '2000000900000900' });
    expect(await notify('SUBSCRIBED', second)).toBe(200);
    expect(await outcomes()).toEqual(['SUBSCRIBED:applied', 'SUBSCRIBED:refused']);
    // Apple charged for it: it stays on record as refused, for support, also when Apple renews it.
    const transactions = async () => (await db.executor.selectFrom('app_store_transactions')
      .select(['transaction_id', 'outcome']).orderBy('transaction_id').execute()).map((row) => [row.transaction_id, row.outcome]);
    expect(await transactions()).toEqual([[OTID, 'fulfilled'], ['2000000900000900', 'refused']]);
    expect(logs).toContainEqual(expect.objectContaining({ event: 'app_store.paid_source_conflict', alert: 'support' }));
    expect(await notify('SUBSCRIBED', second)).toBe(200);
    expect(await transactions()).toEqual([[OTID, 'fulfilled'], ['2000000900000900', 'refused']]);
    expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ appStoreOriginalTransactionId: OTID });
    expect(await access()).toBe(true);
  });

  it('keeps sandbox notifications on test accounts and real ones off them', async () => {
    appleHolds(1, { environment: 'Sandbox' });
    expect(await notify('SUBSCRIBED', transactionPayload({ appAccountToken: token, environment: 'Sandbox' }))).toBe(200);
    expect(await getBillingEntitlement(db, OWNER)).toBeUndefined();

    const testerToken = await ensureAppStoreAccountToken(db, TESTER, NOW);
    const production = transactionPayload({ appAccountToken: testerToken, transactionId: '2000000900000777', originalTransactionId: '2000000900000777' });
    apple.subscriptions.set('2000000900000777', { status: 1, transaction: production, renewal: renewalPayload({ originalTransactionId: '2000000900000777' }) });
    expect(await notify('SUBSCRIBED', production)).toBe(200);
    expect(await getBillingEntitlement(db, TESTER)).toBeUndefined();
    expect(await outcomes()).toEqual(['SUBSCRIBED:refused', 'SUBSCRIBED:refused']);

    const sandbox = transactionPayload({ appAccountToken: testerToken, environment: 'Sandbox', transactionId: '2000000900000778', originalTransactionId: '2000000900000778' });
    apple.subscriptions.set('2000000900000778', { status: 1, transaction: sandbox, renewal: renewalPayload({ originalTransactionId: '2000000900000778', environment: 'Sandbox' }) });
    expect(await notify('SUBSCRIBED', sandbox)).toBe(200);
    expect(await getBillingEntitlement(db, TESTER)).toMatchObject({ source: 'app_store', status: 'active' });
  });

  it('records a consumption request and a test notification without calling Apple or answering', async () => {
    appleHolds(1);
    expect(await notify('CONSUMPTION_REQUEST', creditPayload({ appAccountToken: token }), { subtype: undefined })).toBe(200);
    expect(await notify('TEST', null)).toBe(200);
    expect(await outcomes()).toEqual(['CONSUMPTION_REQUEST:recorded', 'TEST:recorded']);
    expect(apple.calls).toEqual([]);
  });

  it('answers 503 and changes nothing while Apple is unreachable, so Apple delivers it again', async () => {
    const first = appleHolds(1);
    await notify('SUBSCRIBED', first);
    apple.down = true;
    clock = new Date(at(31 * DAY));
    appleHolds(2);
    const expired = await notification('EXPIRED', first);
    expect(await deliver(expired)).toBe(503);
    expect(await outcomes()).toEqual(['SUBSCRIBED:applied']);
    expect(await access()).toBe(true);
    apple.down = false;
    expect(await deliver(expired)).toBe(200);
    expect(await access()).toBe(false);
  });

  it('keeps processing renewals with the purchase flag off', async () => {
    const first = appleHolds(1);
    await notify('SUBSCRIBED', first);
    canPurchase = false;
    appleHolds(1, { transactionId: '2000000900000002', expiresDate: at(60 * DAY) });
    await notify('DID_RENEW', first);
    expect(await subscriptionRow()).toMatchObject({ expires_at: new Date(at(60 * DAY)) });
  });

  it('grants a credit pack once, takes back only the unspent part on refund, and restores it when reversed', async () => {
    const machineId = await readyComputer();
    const pack = creditPayload({ appAccountToken: token });
    apple.transactions.set(String(pack.transactionId), pack);
    expect(await notify('ONE_TIME_CHARGE', pack)).toBe(200);
    expect(await notify('ONE_TIME_CHARGE', pack)).toBe(200);
    const balance = () => db.executor.selectFrom('ai_funded_runtime_balances')
      .select(['credit_balance_microusd', 'addon_balance_microusd']).where('machine_id', '=', machineId).executeTakeFirstOrThrow();
    expect(await balance()).toMatchObject({ credit_balance_microusd: 10_000_000, addon_balance_microusd: 10_000_000 });

    // The owner spent $6 of the pack.
    await db.executor.updateTable('ai_funded_runtime_balances')
      .set({ credit_balance_microusd: 4_000_000, addon_balance_microusd: 4_000_000 }).where('machine_id', '=', machineId).execute();
    apple.transactions.set(String(pack.transactionId), { ...pack, revocationDate: at(), revocationReason: 0 });
    expect(await notify('REFUND', pack)).toBe(200);
    expect(await balance()).toMatchObject({ credit_balance_microusd: 0, addon_balance_microusd: 0 });
    const restriction = () => db.executor.selectFrom('ai_funded_credit_restrictions').select(['debt_microusd', 'frozen'])
      .where('machine_id', '=', machineId).executeTakeFirst();
    expect(await restriction()).toEqual({ debt_microusd: 6_000_000, frozen: true });
    // Apple repeats itself: nothing is taken twice, and the debt is not counted twice.
    expect(await notify('REFUND', pack)).toBe(200);
    expect(await balance()).toMatchObject({ credit_balance_microusd: 0 });
    expect(await restriction()).toEqual({ debt_microusd: 6_000_000, frozen: true });

    apple.transactions.set(String(pack.transactionId), pack);
    expect(await notify('REFUND_REVERSED', pack)).toBe(200);
    expect(await balance()).toMatchObject({ credit_balance_microusd: 4_000_000, addon_balance_microusd: 4_000_000 });
    expect(await restriction()).toEqual({ debt_microusd: 0, frozen: false });
    expect(await db.executor.selectFrom('ai_funded_credit_ledger').select(['kind', 'amount_microusd'])
      .where('machine_id', '=', machineId).execute())
      .toEqual(expect.arrayContaining([
        { kind: 'addon_grant', amount_microusd: 10_000_000 },
        { kind: 'addon_reversal', amount_microusd: -4_000_000 },
        { kind: 'addon_grant', amount_microusd: 4_000_000 },
      ]));
  });

  describe('credit packs refunded and reinstated', () => {
    const balance = (machineId: string) => db.executor.selectFrom('ai_funded_runtime_balances')
      .select(['credit_balance_microusd', 'addon_balance_microusd']).where('machine_id', '=', machineId).executeTakeFirst();
    const ledger = (machineId: string) => db.executor.selectFrom('ai_funded_credit_ledger').select(['kind', 'amount_microusd'])
      .where('machine_id', '=', machineId).orderBy('created_at').execute();
    const debt = (machineId: string) => db.executor.selectFrom('ai_funded_credit_restrictions').select('debt_microusd')
      .where('machine_id', '=', machineId).executeTakeFirst();

    it('grants a pack refunded before it was ever granted once Apple reverses the refund, once', async () => {
      const machineId = await readyComputer();
      const pack = creditPayload({ appAccountToken: token });
      apple.transactions.set(String(pack.transactionId), { ...pack, revocationDate: at(), revocationReason: 0 });
      expect(await notify('REFUND', pack)).toBe(200);
      expect(await ledger(machineId)).toEqual([]);

      apple.transactions.set(String(pack.transactionId), pack);
      apple.signedAt = at(60_000);
      expect(await notify('REFUND_REVERSED', pack)).toBe(200);
      expect(await ledger(machineId)).toEqual([{ kind: 'addon_grant', amount_microusd: 10_000_000 }]);
      expect(await notify('REFUND_REVERSED', pack)).toBe(200);
      expect(await ledger(machineId)).toEqual([{ kind: 'addon_grant', amount_microusd: 10_000_000 }]);
      expect(await balance(machineId)).toMatchObject({ credit_balance_microusd: 10_000_000 });
      expect(await db.executor.selectFrom('app_store_transactions').select(['outcome', 'revocation_date']).executeTakeFirst())
        .toEqual({ outcome: 'credited', revocation_date: null });
    });

    it('keeps the credit when a refund read before Apple reversed it is stored after the reversal', async () => {
      const machineId = await readyComputer();
      const pack = creditPayload({ appAccountToken: token });
      const id = String(pack.transactionId);
      apple.transactions.set(id, pack);
      await notify('ONE_TIME_CHARGE', pack);
      // Apple refunds; a webhook reads that state, then stalls...
      apple.transactions.set(id, { ...pack, revocationDate: at(), revocationReason: 0 });
      apple.signedAt = at(60_000);
      const held = holdNextAppleAnswer();
      const refund = notify('REFUND', pack);
      await held.reached;
      // ...while Apple reverses the refund and that webhook commits first.
      apple.transactions.set(id, pack);
      apple.signedAt = at(120_000);
      expect(await notify('REFUND_REVERSED', pack)).toBe(200);
      held.release();
      expect(await refund).toBe(200);
      expect(await balance(machineId)).toMatchObject({ credit_balance_microusd: 10_000_000, addon_balance_microusd: 10_000_000 });
      expect(await ledger(machineId)).toEqual([{ kind: 'addon_grant', amount_microusd: 10_000_000 }]);
      expect(await debt(machineId)).toBeUndefined();
    });

    it('applies a refund stored unclaimed once Restore has claimed and granted the pack', async () => {
      const machineId = await readyComputer();
      const tokenless = creditPayload();
      const id = String(tokenless.transactionId);
      apple.transactions.set(id, { ...tokenless, revocationDate: at(), revocationReason: 0 });
      expect(await notify('REFUND', tokenless)).toBe(200);
      expect(await outcomes()).toEqual(['REFUND:unclaimed']);

      // Restore claims the pack from the app's copy, which predates the refund.
      const restoreApp = new Hono();
      restoreApp.route('/billing', createBillingRoutes({
        db, stripe: unusedStripe, env, now: () => clock, resolveClerkUserId: async () => OWNER,
        fundedAiRepository: funded, appStore: { canPurchaseInApp: async () => true, purchases },
      }));
      const restored = await restoreApp.request('/billing/app-store/restore', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ signedTransactions: [await signAppStoreJws(tokenless)], claim: true }),
      });
      expect(await restored.json()).toMatchObject({ restored: 1 });
      expect(await balance(machineId)).toMatchObject({ credit_balance_microusd: 10_000_000 });

      await runDailyAppStoreJob(worker());
      expect(await outcomes()).toEqual(['REFUND:applied']);
      expect(await balance(machineId)).toMatchObject({ credit_balance_microusd: 0 });
      expect(await ledger(machineId)).toEqual([
        { kind: 'addon_grant', amount_microusd: 10_000_000 }, { kind: 'addon_reversal', amount_microusd: -10_000_000 },
      ]);
    });
  });

  describe('stale state', () => {
    it('lets no old purchase fulfill an intent the owner opened since', async () => {
      const first = appleHolds(1);
      await notify('SUBSCRIBED', first);
      const intentId = randomUUID();
      await db.executor.insertInto('app_store_purchase_intents').values({
        intent_id: intentId, clerk_user_id: OWNER, kind: 'plan', product_id: BUILDER, plan_slug: 'matrix_builder',
        region_slug: 'region_hel1', status: 'open', expires_at: new Date(at(DAY)), created_at: NOW,
      }).execute();
      // Apple signs every answer afresh: the same purchase, a newer signature.
      apple.signedAt = at(60_000);
      await notify('DID_CHANGE_RENEWAL_STATUS', first, { subtype: 'AUTO_RENEW_ENABLED' });
      expect(await db.executor.selectFrom('app_store_purchase_intents').select(['status', 'transaction_id'])
        .where('intent_id', '=', intentId).executeTakeFirst()).toEqual({ status: 'open', transaction_id: null });
    });

    it('changes nothing when an older plan state commits after newer ones from the reconciler and the app', async () => {
      await readyComputer();
      clock = new Date(at(-35 * DAY));
      apple.signedAt = clock.getTime();
      const first = appleHolds(1, { purchaseDate: at(-35 * DAY), expiresDate: at(-5 * DAY) });
      await notify('SUBSCRIBED', first);
      clock = NOW;

      // A webhook reads a grace period, then stalls; the reconciler then learns the plan expired.
      appleHolds(4, { purchaseDate: at(-35 * DAY), expiresDate: at(-5 * DAY) }, { gracePeriodExpiresDate: at(3 * DAY), isInBillingRetryPeriod: true });
      apple.signedAt = at();
      const held = holdNextAppleAnswer();
      const grace = notify('DID_FAIL_TO_RENEW', first, { subtype: 'GRACE_PERIOD' });
      await held.reached;
      appleHolds(2, { purchaseDate: at(-35 * DAY), expiresDate: at(-5 * DAY) }, { autoRenewStatus: 0 });
      apple.signedAt = at(60_000);
      expect(await reconcileAppStoreSubscriptions(worker())).toMatchObject({ checked: 1, failed: 0 });
      held.release();
      expect(await grace).toBe(200);
      expect(await subscriptionRow()).toMatchObject({ status: 'expired' });
      expect(await access()).toBe(false);

      // The owner subscribes again from the app; a webhook reads that renewal, then stalls while Apple refunds it.
      const renewal = transactionPayload({ appAccountToken: token, transactionId: '2000000900000002', purchaseDate: at(), expiresDate: at(30 * DAY) });
      apple.subscriptions.set(OTID, { status: 1, transaction: renewal, renewal: renewalPayload() });
      const appRoute = new Hono();
      appRoute.route('/billing', createBillingRoutes({
        db, stripe: unusedStripe, env, now: () => clock, resolveClerkUserId: async () => OWNER,
        appStore: { canPurchaseInApp: async () => true, purchases },
      }));
      const posted = await appRoute.request('/billing/app-store/transactions', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ signedTransaction: await signAppStoreJws(renewal) }),
      });
      expect(posted.status).toBe(200);
      expect(await access()).toBe(true);
      apple.signedAt = at(120_000);
      const heldRenewal = holdNextAppleAnswer();
      const renewed = notify('DID_RENEW', renewal);
      await heldRenewal.reached;
      appleHolds(5, { transactionId: '2000000900000002', purchaseDate: at(), expiresDate: at(30 * DAY), revocationDate: at(), revocationReason: 0 });
      apple.signedAt = at(180_000);
      expect(await notify('REFUND', renewal)).toBe(200);
      heldRenewal.release();
      expect(await renewed).toBe(200);
      expect(await access()).toBe(false);
      expect(await db.executor.selectFrom('app_store_transactions').select('outcome')
        .where('transaction_id', '=', '2000000900000002').executeTakeFirst()).toEqual({ outcome: 'revoked' });
    });

    it('records nothing from a state older than the one stored, even a transaction never seen', async () => {
      // A webhook reads the first purchase, then stalls while the renewal's webhook commits.
      const first = appleHolds(1);
      const held = holdNextAppleAnswer();
      const subscribed = notify('SUBSCRIBED', first);
      await held.reached;
      const renewal = appleHolds(1, { transactionId: '2000000900000002', purchaseDate: at(60_000), expiresDate: at(60 * DAY) });
      apple.signedAt = at(60_000);
      expect(await notify('DID_RENEW', renewal)).toBe(200);
      held.release();
      expect(await subscribed).toBe(200);
      expect(await db.executor.selectFrom('app_store_transactions').select('transaction_id').execute())
        .toEqual([{ transaction_id: '2000000900000002' }]);
      expect(await subscriptionRow()).toMatchObject({ expires_at: new Date(at(60 * DAY)) });
    });

    it('never un-revokes a refunded renewal from an older notification Apple delivers late', async () => {
      const first = appleHolds(1);
      const olderNotification = await notification('DID_RENEW', first, { signedDate: at() });
      await notify('SUBSCRIBED', first);
      appleHolds(5, { revocationDate: at(), revocationReason: 0 });
      apple.signedAt = at(60_000);
      await notify('REFUND', { ...first, revocationDate: at(), revocationReason: 0, signedDate: at(60_000) });
      // A renewal of the same plan since: the current state is newer, the late notification's transaction is not.
      appleHolds(1, { transactionId: '2000000900000002', purchaseDate: at(120_000), expiresDate: at(60 * DAY) });
      apple.signedAt = at(120_000);
      expect(await deliver(olderNotification)).toBe(200);
      expect(await db.executor.selectFrom('app_store_transactions').select(['transaction_id', 'outcome'])
        .orderBy('transaction_id').execute()).toEqual([
        { transaction_id: OTID, outcome: 'revoked' }, { transaction_id: '2000000900000002', outcome: 'fulfilled' },
      ]);
    });
  });

  it('erases App Store rows with the account except a tombstone, and ignores later notifications for it', async () => {
    const first = appleHolds(1);
    await notify('SUBSCRIBED', first);
    await eraseOwnerPlatformData(db, OWNER);
    expect(await db.executor.selectFrom('app_store_accounts').selectAll().execute()).toEqual([]);
    expect(await db.executor.selectFrom('app_store_purchase_intents').selectAll().execute()).toEqual([]);
    expect(await subscriptionRow()).toMatchObject({ clerk_user_id: null, region_slug: null, tombstoned_at: expect.any(Date) });
    expect(await db.executor.selectFrom('app_store_transactions').select('clerk_user_id').execute()).toEqual([{ clerk_user_id: null }]);

    appleHolds(1, { transactionId: '2000000900000002', expiresDate: at(60 * DAY) });
    expect(await notify('DID_RENEW', first)).toBe(200);
    expect(await outcomes()).toEqual(['SUBSCRIBED:applied', 'DID_RENEW:recorded']);
    expect(await getBillingEntitlement(db, OWNER)).toBeUndefined();
    expect(await subscriptionRow()).toMatchObject({ clerk_user_id: null });
  });

  describe('the computer follows the plan', () => {
    const actions = () => db.executor.selectFrom('billing_runtime_actions')
      .select(['action', 'reason', 'status', 'app_store_original_transaction_id', 'stripe_subscription_id'])
      .orderBy('created_at').orderBy('action', 'desc').orderBy('status').execute();
    const suspendAction = { action: 'suspend', reason: 'app_store_lapsed', app_store_original_transaction_id: OTID, stripe_subscription_id: null };
    const resumeAction = { action: 'resume', reason: 'billing_recovered', app_store_original_transaction_id: OTID, stripe_subscription_id: null };

    it('suspends the computer when the plan lapses, once, and resumes it when access comes back', async () => {
      const machineId = await readyComputer();
      const first = appleHolds(1);
      await notify('SUBSCRIBED', first);
      expect(await actions()).toEqual([]);

      appleHolds(2, {}, { autoRenewStatus: 0 });
      await notify('EXPIRED', first, { subtype: 'VOLUNTARY' });
      await notify('EXPIRED', first, { subtype: 'VOLUNTARY' });
      expect(await access()).toBe(false);
      expect(await actions()).toEqual([{ ...suspendAction, status: 'queued' }]);

      // The dispatcher ran it.
      await db.executor.updateTable('billing_runtime_actions').set({ status: 'completed' }).execute();
      await db.executor.updateTable('user_machines').set({ status: 'suspended' }).where('machine_id', '=', machineId).execute();
      // Apple says it again: the computer is already stopped.
      await notify('EXPIRED', first, { subtype: 'VOLUNTARY' });
      expect(await actions()).toEqual([{ ...suspendAction, status: 'completed' }]);
      const renewal = appleHolds(1, { transactionId: '2000000900000002', purchaseDate: at(), expiresDate: at(60 * DAY) });
      await notify('DID_RENEW', renewal);
      expect(await access()).toBe(true);
      expect(await actions()).toEqual([{ ...suspendAction, status: 'completed' }, { ...resumeAction, status: 'queued' }]);
    });

    it('cancels a suspension that has not run when access comes back, and queues one again on a refund', async () => {
      await readyComputer();
      const first = appleHolds(1);
      await notify('SUBSCRIBED', first);
      appleHolds(3, {}, { isInBillingRetryPeriod: true });
      await notify('GRACE_PERIOD_EXPIRED', first);
      expect(await actions()).toEqual([{ ...suspendAction, status: 'queued' }]);

      const renewal = appleHolds(1, { transactionId: '2000000900000002', purchaseDate: at(), expiresDate: at(60 * DAY) });
      await notify('DID_RENEW', renewal, { subtype: 'BILLING_RECOVERY' });
      // The computer never stopped, so there is nothing to resume.
      expect(await actions()).toEqual([{ ...suspendAction, status: 'canceled' }]);

      appleHolds(5, { transactionId: '2000000900000002', purchaseDate: at(), expiresDate: at(60 * DAY), revocationDate: at(), revocationReason: 0 });
      await notify('REFUND', renewal);
      expect(await actions()).toEqual([{ ...suspendAction, status: 'canceled' }, { ...suspendAction, status: 'queued' }]);
    });

    it('queues nothing for an owner whose account deletion is scheduled', async () => {
      const secret = 'd'.repeat(32);
      vi.stubEnv('ACCOUNT_DELETION_SECRET', secret);
      try {
        await readyComputer();
        const first = appleHolds(1);
        await notify('SUBSCRIBED', first);
        await new AccountDeletionRepository(db.kysely, { secret }).accept({ clerkUserId: OWNER, appleTokens: [] }, false);
        appleHolds(2, {}, { autoRenewStatus: 0 });
        expect(await notify('EXPIRED', first)).toBe(200);
        // The deletion job stops the computer; billing queues nothing for it.
        expect(await actions()).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    describe('a plan with a larger computer', () => {
      const product = (plan: string) => `com.matrixos.mobile.plan.${plan}.monthly`;
      const holds = (plan: string, transaction: Record<string, unknown> = {}) => appleHolds(1,
        { productId: product(plan), ...transaction }, { productId: product(plan), autoRenewProductId: product(plan) });
      const paged = () => logs.filter((line) => line.event === 'app_store.upgrade_not_resized');

      /** A Starter-sized computer in Helsinki. */
      async function starterComputer() {
        const machineId = await readyComputer();
        await db.executor.updateTable('user_machines').set({ location: 'hel1', server_type: 'cpx22' }).where('machine_id', '=', machineId).execute();
        return machineId;
      }

      it('pages support once for each change to it, since no resize follows yet', async () => {
        const machineId = await starterComputer();
        await notify('SUBSCRIBED', holds('starter'));
        expect(paged()).toEqual([]);

        // Upgraded from iOS Settings: Apple applies it at once.
        const upgrade = holds('builder', { transactionId: '2000000900000002', purchaseDate: at() });
        const upgraded = await notification('DID_CHANGE_RENEWAL_PREF', upgrade, { subtype: 'UPGRADE' });
        expect(await deliver(upgraded)).toBe(200);
        expect((await getBillingEntitlement(db, OWNER))?.planSlug).toBe('matrix_builder');
        expect(paged()).toEqual([expect.objectContaining({
          severity: 'ERROR', alert: 'support', clerkUserId: OWNER, machineId, fromPlan: 'matrix_starter', toPlan: 'matrix_builder',
        })]);
        // Apple delivers it again, and states the same change in a later notification.
        expect(await deliver(upgraded)).toBe(200);
        apple.signedAt = at(1000);
        expect(await notify('DID_RENEW', upgrade)).toBe(200);
        expect(paged()).toHaveLength(1);

        // The downgrade Apple applies at renewal keeps the larger computer.
        clock = new Date(at(30 * DAY));
        apple.signedAt = clock.getTime();
        await notify('DID_RENEW', holds('starter', { transactionId: '2000000900000003', purchaseDate: at(30 * DAY), expiresDate: at(60 * DAY) }));
        expect((await getBillingEntitlement(db, OWNER))?.planSlug).toBe('matrix_starter');
        expect(paged()).toHaveLength(1);

        // A later upgrade is a new change.
        await notify('DID_CHANGE_RENEWAL_PREF', holds('max', { transactionId: '2000000900000004', purchaseDate: at(31 * DAY), expiresDate: at(61 * DAY) }),
          { subtype: 'UPGRADE' });
        expect(paged()).toEqual([expect.anything(), expect.objectContaining({ fromPlan: 'matrix_starter', toPlan: 'matrix_max' })]);
      });

      it('pages nothing for a move back up to the size the computer already has', async () => {
        const machineId = await readyComputer();
        await db.executor.updateTable('user_machines').set({ location: 'hel1', server_type: 'cpx42' }).where('machine_id', '=', machineId).execute();
        await notify('SUBSCRIBED', holds('builder'));
        clock = new Date(at(30 * DAY));
        apple.signedAt = clock.getTime();
        // Downgraded at renewal: the computer stays Builder-sized.
        await notify('DID_RENEW', holds('starter', { transactionId: '2000000900000003', purchaseDate: at(30 * DAY), expiresDate: at(60 * DAY) }));
        // 7.2 offers Builder again, since it fits the running computer.
        await notify('DID_CHANGE_RENEWAL_PREF', holds('builder', { transactionId: '2000000900000004', purchaseDate: at(31 * DAY), expiresDate: at(61 * DAY) }),
          { subtype: 'UPGRADE' });
        expect((await getBillingEntitlement(db, OWNER))?.planSlug).toBe('matrix_builder');
        expect(paged()).toEqual([]);
      });

      it('pages only once the change commits: nothing for a rollback, once when Apple delivers it again', async () => {
        await starterComputer();
        await notify('SUBSCRIBED', holds('starter'));
        // The notification's last write fails, so everything it did rolls back.
        await sql`CREATE FUNCTION test_fail_outcome() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$`
          .execute(db.executor);
        await sql`CREATE TRIGGER test_fail_outcome BEFORE UPDATE ON app_store_notifications
          FOR EACH ROW WHEN (NEW.outcome IS NOT NULL) EXECUTE FUNCTION test_fail_outcome()`.execute(db.executor);
        const upgraded = await notification('DID_CHANGE_RENEWAL_PREF', holds('builder', { transactionId: '2000000900000002', purchaseDate: at() }),
          { subtype: 'UPGRADE' });
        expect(await deliver(upgraded)).toBeGreaterThanOrEqual(500);
        expect((await getBillingEntitlement(db, OWNER))?.planSlug).toBe('matrix_starter');
        expect(paged()).toEqual([]);

        await sql`DROP TRIGGER test_fail_outcome ON app_store_notifications`.execute(db.executor);
        await sql`DROP FUNCTION test_fail_outcome()`.execute(db.executor);
        expect(await deliver(upgraded)).toBe(200);
        expect((await getBillingEntitlement(db, OWNER))?.planSlug).toBe('matrix_builder');
        expect(paged()).toHaveLength(1);
      });

      it('pages support for a computer it cannot size, also once per change', async () => {
        // No location: the computer's region, and so its catalog size, is unknown.
        await readyComputer();
        await notify('SUBSCRIBED', holds('starter'));
        const upgrade = holds('builder', { transactionId: '2000000900000002', purchaseDate: at() });
        await notify('DID_CHANGE_RENEWAL_PREF', upgrade, { subtype: 'UPGRADE' });
        apple.signedAt = at(1000);
        await notify('DID_RENEW', upgrade);
        expect(paged()).toEqual([expect.objectContaining({ alert: 'support', fromPlan: 'matrix_starter', toPlan: 'matrix_builder' })]);
      });
    });
  });

  describe('reconciler and daily job', () => {
    async function subscribedMonthAgo() {
      clock = new Date(at(-35 * DAY));
      apple.signedAt = clock.getTime();
      const first = appleHolds(1, { purchaseDate: at(-35 * DAY), expiresDate: at(-5 * DAY) });
      await notify('SUBSCRIBED', first);
      clock = NOW;
      apple.signedAt = at();
      apple.calls = [];
      return first;
    }

    it('ends a plan still marked active past its expiry plus grace once Apple confirms it ended', async () => {
      await subscribedMonthAgo();
      // Another subscriber whose period has not ended is not asked about.
      const otherToken = await ensureAppStoreAccountToken(db, OTHER, NOW);
      const current = transactionPayload({ appAccountToken: otherToken, transactionId: '2000000900000900', originalTransactionId: '2000000900000900' });
      apple.subscriptions.set('2000000900000900', { status: 1, transaction: current, renewal: renewalPayload({ originalTransactionId: '2000000900000900' }) });
      await notify('SUBSCRIBED', current);
      apple.calls = [];
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ status: 'active' });
      expect(await access()).toBe(true);

      appleHolds(2, { purchaseDate: at(-35 * DAY), expiresDate: at(-5 * DAY) }, { autoRenewStatus: 0 });
      expect(await reconcileAppStoreSubscriptions(worker())).toMatchObject({ checked: 1, failed: 0 });
      expect(apple.calls).toEqual([`GET /inApps/v1/subscriptions/${OTID}`]);
      expect(await subscriptionRow()).toMatchObject({ status: 'expired' });
      expect(await access()).toBe(false);
      expect(await access(OTHER)).toBe(true);
    });

    it('keeps access and pages support when Apple cannot confirm an overdue plan', async () => {
      await subscribedMonthAgo();
      apple.down = true;
      expect(await reconcileAppStoreSubscriptions(worker())).toMatchObject({ checked: 1, failed: 1 });
      expect(await access()).toBe(true);
      expect(logs).toContainEqual(expect.objectContaining({ event: 'app_store.reconcile_overdue', severity: 'ERROR', alert: 'support' }));
    });

    it('counts a plan Apple no longer knows as a failure, and pages support once it is overdue', async () => {
      await subscribedMonthAgo();
      apple.subscriptions.delete(OTID);
      expect(await reconcileAppStoreSubscriptions(worker())).toMatchObject({ checked: 1, failed: 1 });
      expect(logs).toContainEqual(expect.objectContaining({ event: 'app_store.reconcile_overdue', severity: 'ERROR', alert: 'support' }));
    });

    it('keeps reaching healthy rows while more than a batch of rows keep failing', async () => {
      await subscribedMonthAgo();
      const longAgo = new Date(at(-40 * DAY));
      // 500 plans Apple cannot confirm, last changed before the healthy one.
      await db.executor.insertInto('app_store_subscriptions').values(Array.from({ length: 500 }, (_, index) => ({
        original_transaction_id: String(3_000_000_000_000 + index), clerk_user_id: `user_failing${index}`,
        product_id: BUILDER, plan_slug: 'matrix_builder', status: 'active' as const, expires_at: new Date(at(-10 * DAY)),
        auto_renew: true, environment: 'Production' as const, claimed_by: 'purchase' as const,
        last_signed_at: longAgo, created_at: longAgo, updated_at: longAgo,
      }))).execute();
      appleHolds(2, { purchaseDate: at(-35 * DAY), expiresDate: at(-5 * DAY) }, { autoRenewStatus: 0 });
      expect(await reconcileAppStoreSubscriptions(worker())).toMatchObject({ checked: 500, failed: 500 });
      expect(await access()).toBe(true);
      expect(await reconcileAppStoreSubscriptions(worker())).toMatchObject({ checked: 500, failed: 499 });
      expect(await subscriptionRow()).toMatchObject({ status: 'expired' });
      expect(await access()).toBe(false);
    });

    it('applies no sandbox state to an account taken off the test list, from the reconciler or a claim', async () => {
      const testerToken = await ensureAppStoreAccountToken(db, TESTER, NOW);
      clock = new Date(at(-35 * DAY));
      apple.signedAt = clock.getTime();
      const sandbox = appleHolds(1, { appAccountToken: testerToken, environment: 'Sandbox', purchaseDate: at(-35 * DAY), expiresDate: at(-5 * DAY) });
      await notify('SUBSCRIBED', sandbox);
      clock = NOW;
      apple.signedAt = at();
      expect(await access(TESTER)).toBe(true);
      (purchases.config.sandboxAllowlist as Set<string>).delete(TESTER);
      appleHolds(2, { appAccountToken: testerToken, environment: 'Sandbox', purchaseDate: at(-35 * DAY), expiresDate: at(-5 * DAY) }, { autoRenewStatus: 0 });
      await reconcileAppStoreSubscriptions(worker());
      expect(await subscriptionRow()).toMatchObject({ status: 'active' });
      expect(logs).toContainEqual(expect.objectContaining({ event: 'app_store.sandbox_purchase_refused' }));

      // A claim the daily job settles later is held to the same rule.
      await db.executor.insertInto('app_store_notifications').values({
        notification_uuid: randomUUID(), notification_type: 'DID_RENEW', original_transaction_id: OTID, transaction_id: OTID,
        environment: 'Sandbox', signed_date: NOW, received_at: NOW, processed_at: NOW, outcome: 'unclaimed', subtype: null,
      }).execute();
      await runDailyAppStoreJob(worker());
      expect(await subscriptionRow()).toMatchObject({ status: 'active' });
      expect(await outcomes()).toEqual(['SUBSCRIBED:applied', 'DID_RENEW:refused']);
    });

    it('puts the owner\'s token on a claimed purchase when Apple did not take it earlier', async () => {
      const first = appleHolds(1);
      await notify('SUBSCRIBED', first);
      await db.executor.updateTable('app_store_subscriptions')
        .set({ claimed_by: 'restore', app_account_token_synced_at: null }).execute();
      await reconcileAppStoreSubscriptions(worker());
      expect(apple.calls).toContain(`PUT /inApps/v1/transactions/${OTID}/appAccountToken`);
      expect(await subscriptionRow()).toMatchObject({ app_account_token_synced_at: NOW });
    });

    it('backfills a notification Apple could not deliver, once, and alerts about a purchase unclaimed for a week', async () => {
      const first = appleHolds(1);
      apple.history = [await notification('SUBSCRIBED', first)];
      await runDailyAppStoreJob(worker());
      await runDailyAppStoreJob(worker());
      expect(await outcomes()).toEqual(['SUBSCRIBED:applied']);
      expect(await access()).toBe(true);

      clock = new Date(at(-8 * DAY));
      const tokenless = transactionPayload({ transactionId: '2000000900000950', originalTransactionId: '2000000900000950' });
      apple.subscriptions.set('2000000900000950', { status: 1, transaction: tokenless, renewal: renewalPayload({ originalTransactionId: '2000000900000950' }) });
      await notify('SUBSCRIBED', tokenless);
      clock = NOW;
      apple.history = [];
      await runDailyAppStoreJob(worker());
      expect(logs).toContainEqual(expect.objectContaining({ event: 'app_store.purchase_unclaimed', severity: 'ERROR', alert: 'support' }));
    });

    it('backfills only what Apple failed to deliver, and pages support when the backlog runs past what it reads', async () => {
      apple.historyEndless = true;
      await runDailyAppStoreJob(worker());
      // 20 pages from each of Production and Sandbox (the test list is not empty).
      expect(apple.historyRequests).toHaveLength(40);
      expect(apple.historyRequests.every((body) => body.onlyFailures === true)).toBe(true);
      expect(logs).toContainEqual(expect.objectContaining({ event: 'app_store.notification_history_truncated', severity: 'ERROR', alert: 'support' }));
    });

    it('gives every unclaimed purchase its turn when more are waiting than one run checks', async () => {
      const ids = Array.from({ length: 51 }, (_, index) => String(2_000_000_950_000_000 + index));
      for (const id of ids) {
        apple.subscriptions.set(id, {
          status: 1, transaction: transactionPayload({ transactionId: id, originalTransactionId: id }),
          renewal: renewalPayload({ originalTransactionId: id }),
        });
      }
      await db.executor.insertInto('app_store_notifications').values(ids.map((id, index) => ({
        notification_uuid: randomUUID(), notification_type: 'SUBSCRIBED', subtype: null, original_transaction_id: id,
        transaction_id: id, environment: 'Production' as const, signed_date: new Date(at(-20 * DAY + index * 60_000)),
        received_at: new Date(at(-20 * DAY + index * 60_000)), processed_at: NOW, outcome: 'unclaimed' as const,
      }))).execute();
      await runDailyAppStoreJob(worker());
      await runDailyAppStoreJob(worker());
      const alerted = new Set(logs.filter((line) => line.event === 'app_store.purchase_unclaimed').map((line) => line.originalTransactionId));
      expect([...alerted].sort()).toEqual(ids);
    });
  });

  describe('free plan restore after an ENG-520 compensation', () => {
    it('never offers the free plan to an owner the App Store bills', async () => {
      await createMetalHostsRepository(db.kysely).upsert({
        id: 'host-a', name: 'host-a', apiUrl: 'https://host-a.metal.example.test:8443', ingressHost: 'host-a.metal.example.test',
        status: 'active', memoryCapacityMib: 131072, admissionCeilingMib: 114688,
      });
      await insertUserMachine(db, {
        machineId: 'machine_free', clerkUserId: OWNER, handle: 'appstore-buyer', status: 'running', runtimeSlot: FREE_RUNTIME_SLOT,
        substrate: 'metal', metalHostId: 'host-a', imageVersion: 'v1', provisionedAt: iso(-10 * DAY),
      });
      await upsertBillingCustomer(db, { clerkUserId: OWNER, stripeCustomerId: 'cus_free', createdAt: iso(), updatedAt: iso() });
      await upsertBillingSubscription(db, {
        clerkUserId: OWNER, stripeCustomerId: 'cus_free', stripeSubscriptionId: 'sub_blocked', runtimeSlot: 'primary',
        planSlug: 'matrix_starter', stripePriceId: 'price_starter', billingInterval: 'monthly', status: 'canceled',
        currentPeriodEnd: null, gracePeriodEndsAt: null, latestEventCreatedAt: iso(), latestEventId: 'evt_blocked', updatedAt: iso(),
      });
      await enqueueCheckoutCompensation(db, {
        stripeSessionId: 'cs_blocked', checkoutAttemptId: 'attempt_blocked', stripeSubscriptionId: 'sub_blocked', at: iso(),
      });
      const restore = () => freeEntitlementToRestoreAfterCompensation(db, { clerkUserId: OWNER, stripeSubscriptionId: 'sub_blocked', at: NOW });
      expect(await restore()).toMatchObject({ source: 'free' });

      // A free computer is never switched by a purchase: support is paged and moves the owner over.
      await notify('SUBSCRIBED', appleHolds(1));
      expect(events()).toContain('app_store.free_owner_subscribed');
      expect(await getBillingEntitlement(db, OWNER)).toBeUndefined();
      const subscription = await subscriptionRow();
      const moved: BillingEntitlement = deriveAppStoreEntitlement(OWNER, subscription!, loadRuntimeCatalog(env), NOW);
      await upsertBillingEntitlement(db, moved);
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'app_store' });
      expect(await restore()).toBeNull();
    });
  });
});
