import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAiFundedPolicyRepository } from '../../packages/platform/src/ai-funded-policy-repository.js';
import { createAppStoreApiClient, importAppStoreApiKey } from '../../packages/platform/src/app-store/api-client.js';
import { AppStoreConfigError, type AppStoreConfig } from '../../packages/platform/src/app-store/config.js';
import { createAppStoreRuntime } from '../../packages/platform/src/app-store/runtime.js';
import { ensureAppStoreAccountToken } from '../../packages/platform/src/app-store/store.js';
import { createAppStoreVerifier } from '../../packages/platform/src/app-store/verifier.js';
import { getRuntimeAccessDecision, type BillingEntitlement } from '../../packages/platform/src/billing.js';
import { resolveEffectiveBillingEntitlementForSlot } from '../../packages/platform/src/billing-entitlement-resolver.js';
import { createBillingRoutes, type StripeBillingClient } from '../../packages/platform/src/billing-routes.js';
import {
  claimCheckoutAttempt,
  getBillingEntitlement,
  insertUserMachine,
  upsertBillingCustomer,
  upsertBillingEntitlement,
  upsertBillingSubscription,
  type PlatformDB,
} from '../../packages/platform/src/db.js';
import type { ServerFeatureFlags } from '../../packages/platform/src/feature-flags/server-flags.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import {
  creditPayload,
  forgedSigningKey,
  signAppStoreJws,
  TEST_APP_APPLE_ID,
  TEST_BUNDLE_ID,
  TEST_ROOT_DER,
  transactionPayload,
} from './app-store-test-chain.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

/**
 * App Store purchase routes (spec 2796, plan layer E2, verification half),
 * through the real billing routes and Postgres. Faults detected: a purchase
 * fulfilled twice or for the wrong owner, a purchase without a token claimed
 * without the owner's consent, a second claimant stealing it, an owner billed
 * by Stripe and Apple at once (or by two Apple IDs), a paid purchase that is
 * refused and then forgotten, an old renewal re-signed later that ends access,
 * a sandbox purchase paying for a real account (or real money taken on a test
 * account), credit granted twice, and one bad item failing a whole Restore.
 */

const OWNER = 'user_appstore_buyer';
const OTHER = 'user_appstore_other';
const TESTER = 'user_review_fresh';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const MODEL = 'anthropic/claude-sonnet-5';
const iso = (offsetMs = 0) => new Date(NOW.getTime() + offsetMs).toISOString();
/** Stripe ids are letters and digits after the prefix. */
const stripeSubscriptionOf = (owner: string) => `sub_${owner.replace(/_/g, '')}`;

const unusedStripe = new Proxy({ apiTimeoutMs: 10_000 }, {
  get(target, key) {
    if (key in target) return target[key as keyof typeof target];
    return () => { throw new Error('stripe must not be called'); };
  },
}) as unknown as StripeBillingClient;

describe('App Store purchase routes', () => {
  let db: PlatformDB;
  let caller = OWNER;
  let clock = NOW;
  let canPurchase = true;
  /** The credit flag; 'fails' when its lookup throws. */
  let creditSales: boolean | 'fails' = true;
  let appleStatus = 200;
  let appleCalls: Array<{ url: string; body: unknown }>;
  let app: Hono;
  let env: NodeJS.ProcessEnv;
  let funded: ReturnType<typeof createAiFundedPolicyRepository>;
  let relayReady = true;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    caller = OWNER;
    clock = NOW;
    canPurchase = true;
    creditSales = true;
    appleStatus = 200;
    appleCalls = [];
    env = { STRIPE_PRICE_MATRIX_STARTER_MONTHLY: 'price_starter' };
    relayReady = true;
    funded = createAiFundedPolicyRepository({ db, credentialHashSecret: 's'.repeat(32), now: () => NOW });
    await funded.updateGlobalPolicy({ expectedRevision: 0, enabled: true, allowedModelIds: [MODEL] });
    const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
      .export({ type: 'pkcs8', format: 'pem' }).toString();
    const apiKey = { privateKeyPem: key, keyId: 'ABC123DEF4', issuerId: '57246542-96fe-1a63-e053-0824d011072a' };
    const config: AppStoreConfig = {
      bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID, apiKey,
      sandboxAllowlist: new Set([TESTER]), allowXcodeEnvironment: false,
    };
    const signingKey = await importAppStoreApiKey(key);
    app = new Hono();
    app.route('/billing', createBillingRoutes({
      db,
      stripe: unusedStripe,
      env,
      resolveClerkUserId: async () => caller,
      now: () => clock,
      fundedAiRepository: funded,
      fundedModelProbes: { probe: async () => ({ ready: relayReady, checkedAt: iso(), staleAfter: iso(30_000) }) },
      appStore: {
        canPurchaseInApp: async () => canPurchase,
        canPurchaseCreditInApp: async () => {
          if (creditSales === 'fails') throw new Error('flag service unreachable');
          return creditSales;
        },
        purchases: {
          config,
          verifier: createAppStoreVerifier({
            rootCertificates: [TEST_ROOT_DER], bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID,
            allowXcodeEnvironment: false, enableOnlineChecks: false,
          }),
          // Apple's server API is faked at its HTTP boundary only.
          apiClient: createAppStoreApiClient({
            signingKey,
            keyId: apiKey.keyId,
            issuerId: apiKey.issuerId,
            bundleId: TEST_BUNDLE_ID,
            fetch: async (url, init) => {
              appleCalls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
              return new Response(null, { status: appleStatus });
            },
          }),
        },
      },
    }));
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  async function post(path: string, body: unknown, as = OWNER) {
    caller = as;
    const response = await app.request(`/billing${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  }

  const builderIntent = (as = OWNER) => post('/app-store/intents', { kind: 'plan', planSlug: 'matrix_builder', regionSlug: 'region_hel1' }, as);
  const tokenOf = (owner: string) => ensureAppStoreAccountToken(db, owner, NOW);
  const rows = async () => ({
    subscriptions: await db.executor.selectFrom('app_store_subscriptions').selectAll().execute(),
    transactions: await db.executor.selectFrom('app_store_transactions').selectAll().execute(),
  });
  const access = async (owner = OWNER) =>
    getRuntimeAccessDecision(await resolveEffectiveBillingEntitlementForSlot(db, owner, clock, 'primary', env), clock).runtimeProxyAllowed;
  const subscription = async () => (await rows()).subscriptions[0];
  const stripeEntitlement = (owner: string): BillingEntitlement => ({
    ...buildFreeEntitlement(owner, NOW), source: 'stripe', planSlug: 'matrix_starter', status: 'active',
    defaultServerType: 'cpx22', allowedServerTypes: ['cpx22'], stripeSubscriptionId: stripeSubscriptionOf(owner),
    stripePriceId: 'price_starter', billingInterval: 'monthly', gracePeriodEndsAt: iso(30 * DAY),
  });
  async function subscribeWithStripe(owner: string) {
    await upsertBillingCustomer(db, { clerkUserId: owner, stripeCustomerId: `cus_${owner}`, createdAt: iso(), updatedAt: iso() });
    await upsertBillingSubscription(db, {
      clerkUserId: owner, stripeCustomerId: `cus_${owner}`, stripeSubscriptionId: stripeSubscriptionOf(owner), runtimeSlot: 'primary',
      planSlug: 'matrix_starter', stripePriceId: 'price_starter', billingInterval: 'monthly', status: 'active',
      currentPeriodEnd: iso(30 * DAY), gracePeriodEndsAt: null, latestEventCreatedAt: iso(), latestEventId: `evt_${owner}`, updatedAt: iso(),
    });
    await upsertBillingEntitlement(db, stripeEntitlement(owner));
  }

  /** What web credit checkout needs too: a running, authorized computer with Matrix AI funding on. */
  async function readyComputer(owner = OWNER) {
    const identity = { ownerId: owner, machineId: `machine_${owner}`, runtimeSlot: 'primary' };
    await insertUserMachine(db, {
      machineId: identity.machineId, clerkUserId: owner, handle: owner.replace(/_/g, '-'), status: 'running',
      runtimeSlot: 'primary', activationState: 'authorized', imageVersion: 'v1', provisionedAt: iso(-DAY),
    });
    await funded.setRuntimePolicy({ identity, expectedRevision: 0, enabled: true, allowedModelIds: [MODEL], monthlyBudgetMicrousd: 50_000_000, expiresAt: null });
  }

  describe('intents', () => {
    it('refuses new purchases when the flag is off, and makes the checks web checkout makes', async () => {
      canPurchase = false;
      expect(await builderIntent()).toMatchObject({ status: 503, body: { code: 'unavailable' } });
      canPurchase = true;

      await upsertBillingEntitlement(db, buildFreeEntitlement('user_free_owner', NOW));
      expect((await builderIntent('user_free_owner')).body.code).toBe('free_upgrade_unavailable');
      await subscribeWithStripe('user_stripe_owner');
      expect((await builderIntent('user_stripe_owner')).body.code).toBe('billed_elsewhere');
      await claimCheckoutAttempt(db, {
        id: 'checkout_open', clerkUserId: 'user_checkout_open', runtimeSlot: 'primary', planSlug: 'matrix_builder',
        billingInterval: 'monthly', regionSlug: 'region_hel1', createdAt: iso(),
      });
      expect((await builderIntent('user_checkout_open')).body.code).toBe('billed_elsewhere');
      // The server catalog decides: Max is retired and Falkenstein Builder is a bare-metal waitlist shape.
      env.MATRIX_RUNTIME_CATALOG_JSON = JSON.stringify({ profiles: [
        { sku: 'builder', label: 'Builder', provider: 'hetzner', serverType: 'cpx42', vcpu: 8, memoryGb: 16, diskGb: 320, regionSlug: 'region_hel1', active: true },
        { sku: 'builder', label: 'Builder', provider: 'hetzner', serverType: 'metal', vcpu: 8, memoryGb: 32, diskGb: 240, regionSlug: 'region_fsn1', active: true },
        { sku: 'max', label: 'Max', provider: 'hetzner', serverType: 'cpx52', vcpu: 12, memoryGb: 24, diskGb: 480, regionSlug: null, active: false },
      ] });
      for (const [planSlug, regionSlug] of [['matrix_max', 'region_hel1'], ['matrix_builder', 'region_fsn1']]) {
        expect((await post('/app-store/intents', { kind: 'plan', planSlug, regionSlug })).body.code).toBe('capacity_unavailable');
      }
      expect((await builderIntent()).status).toBe(201);
      await db.executor.deleteFrom('app_store_purchase_intents').execute();
      expect((await post('/app-store/intents', { kind: 'plan', planSlug: 'matrix_builder' })).status).toBe(400);
      expect(await db.executor.selectFrom('app_store_purchase_intents').selectAll().execute()).toEqual([]);
    });

    it('returns the product and the owner\'s stable appAccountToken, at most ten an hour', async () => {
      const first = await builderIntent();
      expect(first).toMatchObject({ status: 201, body: { productId: 'com.matrixos.mobile.plan.builder.monthly' } });
      // The device retrying its purchase names the intent it holds.
      let held = first.body.intentId;
      for (let round = 2; round <= 10; round += 1) {
        const retry = await post('/app-store/intents', {
          kind: 'plan', planSlug: 'matrix_builder', regionSlug: 'region_hel1', replacesIntentId: held,
        });
        expect(retry.body.appAccountToken).toBe(first.body.appAccountToken);
        held = retry.body.intentId;
      }
      expect(await builderIntent()).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
      expect(first.body.appAccountToken).toBe(await tokenOf(OWNER));
    });

    it('sells an App Store subscriber no second plan, only a change of the plan they have', async () => {
      const signedTransaction = await signAppStoreJws(transactionPayload({ appAccountToken: await tokenOf(OWNER) }));
      expect((await post('/app-store/transactions', { signedTransaction })).body.status).toBe('active');
      // Another Apple ID on the device would start a second subscription: refuse it before Apple charges.
      expect(await builderIntent()).toMatchObject({ status: 409, body: { code: 'billed_by_app_store' } });
      const change = (originalTransactionId: string) => post('/app-store/intents', {
        kind: 'plan', planSlug: 'matrix_max', regionSlug: 'region_hel1', originalTransactionId,
      });
      expect((await change('2000000900000999')).body.code).toBe('billed_by_app_store');
      // StoreKit's current entitlement names the subscription, so Apple changes it in place (J8).
      expect(await change('2000000900000001')).toMatchObject({ status: 201, body: { productId: 'com.matrixos.mobile.plan.max.monthly' } });
    });

    it('refuses a change of a subscription another account owns before Apple is asked', async () => {
      const signedTransaction = await signAppStoreJws(transactionPayload({ appAccountToken: await tokenOf(OWNER) }));
      expect((await post('/app-store/transactions', { signedTransaction })).body.status).toBe('active');
      // The Apple ID on this device pays for OWNER's plan; signed in as OTHER, it must not downgrade it.
      const change = (originalTransactionId: string) => post('/app-store/intents', {
        kind: 'plan', planSlug: 'matrix_starter', regionSlug: 'region_hel1', originalTransactionId,
      }, OTHER);
      expect(await change('2000000900000001')).toMatchObject({ status: 409, body: { code: 'linked_to_another_account' } });
      expect(await db.executor.selectFrom('app_store_purchase_intents').selectAll().execute()).toEqual([]);
      // A subscription no account holds yet is a first purchase on this device.
      expect((await change('2000000900000999')).status).toBe(201);
    });

    it('sells no plan change to the plan the subscriber already has', async () => {
      const signedTransaction = await signAppStoreJws(transactionPayload({ appAccountToken: await tokenOf(OWNER) }));
      expect((await post('/app-store/transactions', { signedTransaction })).body.status).toBe('active');
      const change = (planSlug: string) => post('/app-store/intents', {
        kind: 'plan', planSlug, regionSlug: 'region_hel1', originalTransactionId: '2000000900000001',
      });
      expect(await change('matrix_builder')).toMatchObject({ status: 409, body: { code: 'billed_by_app_store' } });
      expect(await db.executor.selectFrom('app_store_purchase_intents').selectAll().execute()).toEqual([]);
      expect(await change('matrix_starter')).toMatchObject({ status: 201, body: { productId: 'com.matrixos.mobile.plan.starter.monthly' } });
    });

    it('sells credit only when web checkout would: paid access, a ready computer, healthy Matrix AI', async () => {
      const creditIntent = () => post('/app-store/intents', { kind: 'credit', pack: 'usd_10' });
      await readyComputer();
      expect((await creditIntent()).body.code).toBe('unavailable');
      await subscribeWithStripe(OWNER);
      relayReady = false;
      expect((await creditIntent()).body.code).toBe('unavailable');
      relayReady = true;
      expect(await creditIntent()).toMatchObject({ status: 201, body: { productId: 'com.matrixos.mobile.credit.usd10' } });
      await subscribeWithStripe(OTHER);
      expect((await post('/app-store/intents', { kind: 'credit', pack: 'usd_10' }, OTHER)).body.code).toBe('unavailable');
    });

    it('sells no credit while credit sales are off or their flag fails, and keeps selling plans', async () => {
      const creditIntent = () => post('/app-store/intents', { kind: 'credit', pack: 'usd_10' });
      await readyComputer();
      await subscribeWithStripe(OWNER);
      for (const off of [false, 'fails'] as const) {
        creditSales = off;
        expect(await creditIntent()).toMatchObject({ status: 503, body: { code: 'unavailable' } });
      }
      expect(await db.executor.selectFrom('app_store_purchase_intents').selectAll().execute()).toEqual([]);
      // Plans do not wait on the credit flag.
      expect((await builderIntent(OTHER)).status).toBe(201);
      creditSales = true;
      expect(await creditIntent()).toMatchObject({ status: 201, body: { productId: 'com.matrixos.mobile.credit.usd10' } });
    });
  });

  describe('transactions', () => {
    it('fulfills a plan once and runs the owner\'s computer on it', async () => {
      const intent = await builderIntent();
      const signedTransaction = await signAppStoreJws(transactionPayload({ appAccountToken: intent.body.appAccountToken }));
      expect(await post('/app-store/transactions', { signedTransaction, intentId: intent.body.intentId }))
        .toEqual({ status: 200, body: { status: 'active' } });
      expect(await post('/app-store/transactions', { signedTransaction })).toEqual({ status: 200, body: { status: 'already_processed' } });

      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({
        source: 'app_store', planSlug: 'matrix_builder', status: 'active', appStoreOriginalTransactionId: '2000000900000001',
      });
      expect(await access()).toBe(true);
      const { subscriptions, transactions } = await rows();
      expect(subscriptions).toMatchObject([{ clerk_user_id: OWNER, region_slug: 'region_hel1', claimed_by: 'purchase', environment: 'Production' }]);
      expect(transactions).toHaveLength(1);
      expect(await db.executor.selectFrom('app_store_purchase_intents').select(['status', 'transaction_id']).execute())
        .toEqual([{ status: 'fulfilled', transaction_id: '2000000900000001' }]);
    });

    it('keeps the newest state when an older signed transaction arrives late', async () => {
      const appAccountToken = await tokenOf(OWNER);
      const renewal = await signAppStoreJws(transactionPayload({
        appAccountToken, transactionId: '2000000900000002', signedDate: NOW.getTime() + 1000, expiresDate: NOW.getTime() + 60 * DAY,
      }));
      const original = await signAppStoreJws(transactionPayload({ appAccountToken }));
      expect((await post('/app-store/transactions', { signedTransaction: renewal })).body.status).toBe('active');
      expect((await post('/app-store/transactions', { signedTransaction: original })).body.status).toBe('active');
      const { subscriptions, transactions } = await rows();
      expect(subscriptions[0]?.expires_at.toISOString()).toBe(iso(60 * DAY));
      expect(transactions).toHaveLength(2);
      expect((await getBillingEntitlement(db, OWNER))?.effectiveUntil).toBe(iso(60 * DAY));
    });

    it('forgets a scheduled plan once the app posts the upgrade that replaced it, and keeps it for a redelivery', async () => {
      const appAccountToken = await tokenOf(OWNER);
      const builder = await signAppStoreJws(transactionPayload({ appAccountToken }));
      expect((await post('/app-store/transactions', { signedTransaction: builder })).body.status).toBe('active');
      // Apple's DID_CHANGE_RENEWAL_PREF recorded a move to Starter.
      const starter = 'com.matrixos.mobile.plan.starter.monthly';
      await db.executor.updateTable('app_store_subscriptions').set({ renewal_product_id: starter }).execute();

      // StoreKit redelivers the current transaction, signed again: the move still stands.
      const again = await signAppStoreJws(transactionPayload({ appAccountToken, signedDate: NOW.getTime() + 1000 }));
      await post('/app-store/transactions', { signedTransaction: again });
      expect(await subscription()).toMatchObject({ plan_slug: 'matrix_builder', renewal_product_id: starter });

      const upgrade = await signAppStoreJws(transactionPayload({
        appAccountToken, transactionId: '2000000900000002', productId: 'com.matrixos.mobile.plan.max.monthly',
        purchaseDate: NOW.getTime(), expiresDate: NOW.getTime() + 60 * DAY,
      }));
      expect((await post('/app-store/transactions', { signedTransaction: upgrade })).body.status).toBe('active');
      expect(await subscription()).toMatchObject({ plan_slug: 'matrix_max', renewal_product_id: null });
    });

    it('never lets an old renewal that Apple signed again lower the period or end access', async () => {
      const appAccountToken = await tokenOf(OWNER);
      const current = await signAppStoreJws(transactionPayload({
        appAccountToken, transactionId: '2000000900000002', purchaseDate: NOW.getTime() - DAY, signedDate: NOW.getTime() - DAY,
      }));
      expect((await post('/app-store/transactions', { signedTransaction: current })).body.status).toBe('active');
      // StoreKit redelivers or restores last month's renewal, signed again just now.
      const previous = await signAppStoreJws(transactionPayload({
        appAccountToken, purchaseDate: NOW.getTime() - 31 * DAY, expiresDate: NOW.getTime() - DAY, signedDate: NOW.getTime(),
      }));
      expect((await post('/app-store/transactions', { signedTransaction: previous })).body.status).toBe('active');
      expect(await subscription()).toMatchObject({ status: 'active', expires_at: new Date(NOW.getTime() + 30 * DAY) });
      expect(await access()).toBe(true);

      // A later renewal that has already run out moves the period on, but only Apple's own state ends access.
      clock = new Date(NOW.getTime() + 40 * DAY);
      const lapsed = await signAppStoreJws(transactionPayload({
        appAccountToken, transactionId: '2000000900000003', purchaseDate: NOW.getTime() + 30 * DAY,
        expiresDate: NOW.getTime() + 35 * DAY, signedDate: clock.getTime(),
      }));
      await post('/app-store/transactions', { signedTransaction: lapsed });
      expect(await subscription()).toMatchObject({ status: 'active', expires_at: new Date(NOW.getTime() + 35 * DAY) });
      expect(await access()).toBe(true);

      // A renewal that Apple marks refunded does end it.
      const refunded = await signAppStoreJws(transactionPayload({
        appAccountToken, transactionId: '2000000900000004', purchaseDate: NOW.getTime() + 35 * DAY,
        expiresDate: NOW.getTime() + 65 * DAY, revocationDate: clock.getTime(), signedDate: clock.getTime(),
      }));
      await post('/app-store/transactions', { signedTransaction: refunded });
      expect((await subscription())?.status).toBe('revoked');
      expect(await access()).toBe(false);
    });

    it('refuses another owner\'s purchase, unknown tokens, forgeries and the wrong environment, writing nothing', async () => {
      const otherToken = await tokenOf(OTHER);
      const ownToken = await tokenOf(OWNER);
      const testerToken = await tokenOf(TESTER);
      const refused: Array<[Record<string, unknown>, string, string?]> = [
        [transactionPayload({ appAccountToken: otherToken }), 'linked_to_another_account'],
        [transactionPayload({ appAccountToken: '0f0e0d0c-0b0a-4909-8807-060504030201' }), 'invalid_purchase'],
        [transactionPayload({ appAccountToken: ownToken, environment: 'Sandbox' }), 'invalid_purchase'],
        [transactionPayload({ appAccountToken: testerToken }), 'invalid_purchase', TESTER],
      ];
      for (const [payload, code, as] of refused) {
        expect((await post('/app-store/transactions', { signedTransaction: await signAppStoreJws(payload) }, as ?? OWNER)).body.code).toBe(code);
      }
      const forged = await signAppStoreJws(transactionPayload({ appAccountToken: ownToken }), forgedSigningKey());
      expect(await post('/app-store/transactions', { signedTransaction: forged })).toMatchObject({ status: 400, body: { code: 'invalid_purchase' } });
      expect(await rows()).toEqual({ subscriptions: [], transactions: [] });
      expect(await getBillingEntitlement(db, OWNER)).toBeUndefined();
    });

    it('leaves a purchase without a token unclaimed until Restore', async () => {
      const signedTransaction = await signAppStoreJws(transactionPayload());
      expect(await post('/app-store/transactions', { signedTransaction })).toEqual({ status: 200, body: { status: 'unclaimed' } });
      expect(await rows()).toEqual({ subscriptions: [], transactions: [] });
    });

    it('fulfills a free Sandbox purchase only for an allowlisted test account, even with the flag off', async () => {
      canPurchase = false;
      const signedTransaction = await signAppStoreJws(transactionPayload({ appAccountToken: await tokenOf(TESTER), environment: 'Sandbox' }));
      expect((await post('/app-store/transactions', { signedTransaction }, TESTER)).body.status).toBe('active');
      expect((await rows()).subscriptions).toMatchObject([{ clerk_user_id: TESTER, environment: 'Sandbox' }]);
    });

    it('grants a credit pack once, as add-on credit on the owner\'s computer', async () => {
      await readyComputer();
      await subscribeWithStripe(OWNER);
      const intent = await post('/app-store/intents', { kind: 'credit', pack: 'usd_10' });
      const signedTransaction = await signAppStoreJws(creditPayload({ appAccountToken: intent.body.appAccountToken }));
      expect((await post('/app-store/transactions', { signedTransaction, intentId: intent.body.intentId })).body.status).toBe('credited');
      expect((await post('/app-store/transactions', { signedTransaction })).body.status).toBe('already_processed');
      expect(await db.executor.selectFrom('ai_funded_credit_ledger').select(['entry_id', 'kind', 'amount_microusd', 'source_reference', 'expires_at'])
        .where('owner_id', '=', OWNER).execute()).toEqual([{
        entry_id: 'appstore:2000000900000500', kind: 'addon_grant', amount_microusd: 10_000_000,
        source_reference: '2000000900000500', expires_at: null,
      }]);
    });

    it('credits a pack already paid for after credit sales and purchases are turned off', async () => {
      await readyComputer();
      await subscribeWithStripe(OWNER);
      const intent = await post('/app-store/intents', { kind: 'credit', pack: 'usd_10' });
      expect(intent.status).toBe(201);
      // Apple charged before the flags went off; turning them off stops new sales only.
      creditSales = false;
      canPurchase = false;
      const signedTransaction = await signAppStoreJws(creditPayload({ appAccountToken: intent.body.appAccountToken }));
      expect((await post('/app-store/transactions', { signedTransaction, intentId: intent.body.intentId })).body.status).toBe('credited');
      expect(await db.executor.selectFrom('ai_funded_credit_ledger').select(['entry_id', 'amount_microusd'])
        .where('owner_id', '=', OWNER).execute()).toEqual([{ entry_id: 'appstore:2000000900000500', amount_microusd: 10_000_000 }]);
    });

    it('runs the computer for an owner whose stored plan came from another slot\'s Stripe subscription', async () => {
      await upsertBillingCustomer(db, { clerkUserId: OWNER, stripeCustomerId: `cus_${OWNER}`, createdAt: iso(), updatedAt: iso() });
      await upsertBillingSubscription(db, {
        clerkUserId: OWNER, stripeCustomerId: `cus_${OWNER}`, stripeSubscriptionId: 'sub_tools', runtimeSlot: 'tools',
        planSlug: 'matrix_starter', stripePriceId: 'price_starter', billingInterval: 'monthly', status: 'active',
        currentPeriodEnd: iso(30 * DAY), gracePeriodEndsAt: null, latestEventCreatedAt: iso(), latestEventId: 'evt_tools', updatedAt: iso(),
      });
      await upsertBillingEntitlement(db, { ...stripeEntitlement(OWNER), stripeSubscriptionId: 'sub_tools' });
      const intent = await builderIntent();
      expect(intent.status).toBe(201);
      const signedTransaction = await signAppStoreJws(transactionPayload({ appAccountToken: intent.body.appAccountToken }));
      expect((await post('/app-store/transactions', { signedTransaction, intentId: intent.body.intentId })).body.status).toBe('active');
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'app_store', appStoreOriginalTransactionId: '2000000900000001' });
      expect(await access()).toBe(true);
    });

    it('never switches a free computer, and takes a Stripe computer over without calling Stripe', async () => {
      await upsertBillingEntitlement(db, buildFreeEntitlement('user_free_owner', NOW));
      const freePurchase = await signAppStoreJws(transactionPayload({ appAccountToken: await tokenOf('user_free_owner') }));
      expect((await post('/app-store/transactions', { signedTransaction: freePurchase }, 'user_free_owner')).body.status).toBe('pending');
      expect((await getBillingEntitlement(db, 'user_free_owner'))?.source).toBe('free');

      await subscribeWithStripe(OWNER);
      const stripeOwnerPurchase = await signAppStoreJws(transactionPayload({
        appAccountToken: await tokenOf(OWNER), transactionId: '2000000900000777', originalTransactionId: '2000000900000777',
      }));
      // Apple has charged and cannot be refused: the App Store takes the computer over and the
      // conflict sweep (app-store-stripe-conflicts.test.ts) undoes Stripe after this commits.
      expect(await post('/app-store/transactions', { signedTransaction: stripeOwnerPurchase }))
        .toMatchObject({ status: 200, body: { status: 'active' } });
      expect((await getBillingEntitlement(db, OWNER))?.source).toBe('app_store');
      // The free owner's purchase stays on record as refused, for support.
      expect((await rows()).transactions.map((row) => [row.clerk_user_id, row.outcome]).sort())
        .toEqual([[OWNER, 'fulfilled'], ['user_free_owner', 'refused']]);
      expect((await rows()).subscriptions.map((row) => row.clerk_user_id).sort()).toEqual([OWNER, 'user_free_owner']);
    });

    it('records a second Apple ID\'s plan as refused and keeps the first one running', async () => {
      const appAccountToken = await tokenOf(OWNER);
      await post('/app-store/transactions', { signedTransaction: await signAppStoreJws(transactionPayload({ appAccountToken })) });
      const second = await signAppStoreJws(transactionPayload({
        appAccountToken, transactionId: '2000000900000900', originalTransactionId: '2000000900000900',
      }));
      expect(await post('/app-store/transactions', { signedTransaction: second }))
        .toMatchObject({ status: 409, body: { code: 'billed_elsewhere' } });
      expect((await rows()).transactions.map((row) => [row.transaction_id, row.outcome]).sort())
        .toEqual([['2000000900000001', 'fulfilled'], ['2000000900000900', 'refused']]);
      expect((await rows()).subscriptions.map((row) => row.original_transaction_id)).toEqual(['2000000900000001']);
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ appStoreOriginalTransactionId: '2000000900000001' });
      expect(await access()).toBe(true);
      // Apple charged and nothing was applied: a redelivery gets the same answer, so the app keeps it for support.
      expect(await post('/app-store/transactions', { signedTransaction: second }))
        .toMatchObject({ status: 409, body: { code: 'billed_elsewhere' } });
    });

    it('takes at most twenty transactions an hour from one owner', async () => {
      for (let round = 1; round <= 20; round += 1) {
        expect((await post('/app-store/transactions', { signedTransaction: 'not-a-jws' })).status).toBe(400);
      }
      expect(await post('/app-store/transactions', { signedTransaction: 'not-a-jws' })).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
      expect((await post('/app-store/transactions', { signedTransaction: 'not-a-jws' }, OTHER)).status).toBe(400);
    });
  });

  describe('restore', () => {
    it('lets the first owner who agrees to claim a purchase without a token keep it, then puts their token on it at Apple', async () => {
      const signedTransaction = await signAppStoreJws(transactionPayload());
      expect(await post('/app-store/restore', { signedTransactions: [signedTransaction], claim: true }))
        .toEqual({ status: 200, body: { restored: 1, linkedElsewhere: 0, nothingFound: 0, pending: 0, notApplied: 0, unclaimed: 0 } });
      expect(await access()).toBe(true);
      expect(appleCalls).toEqual([{
        url: 'https://api.storekit.apple.com/inApps/v1/transactions/2000000900000001/appAccountToken',
        body: { appAccountToken: await tokenOf(OWNER) },
      }]);
      expect((await rows()).subscriptions).toMatchObject([{ clerk_user_id: OWNER, claimed_by: 'restore' }]);
      expect((await rows()).subscriptions[0]?.app_account_token_synced_at).not.toBeNull();

      expect((await post('/app-store/restore', { signedTransactions: [signedTransaction], claim: true }, OTHER)).body)
        .toEqual({ restored: 0, linkedElsewhere: 1, nothingFound: 0, pending: 0, notApplied: 0, unclaimed: 0 });
      expect(await access(OTHER)).toBe(false);
      expect((await post('/app-store/restore', { signedTransactions: [signedTransaction] })).body.restored).toBe(1);
      expect(appleCalls).toHaveLength(1);
    });

    it('keeps the claim when Apple does not take the token', async () => {
      appleStatus = 503;
      const signedTransaction = await signAppStoreJws(transactionPayload());
      expect((await post('/app-store/restore', { signedTransactions: [signedTransaction], claim: true })).body.restored).toBe(1);
      expect(appleCalls).toHaveLength(1);
      expect((await rows()).subscriptions).toMatchObject([{ clerk_user_id: OWNER, app_account_token_synced_at: null }]);
      expect(await access()).toBe(true);
    });

    it('restores what it can when one item fails, and still puts the token on what it claimed', async () => {
      // A credit pack bought before the computer existed has nowhere to go yet.
      const creditPack = await signAppStoreJws(creditPayload({ appAccountToken: await tokenOf(OWNER) }));
      const subscriptionWithoutToken = await signAppStoreJws(transactionPayload());
      expect(await post('/app-store/restore', { signedTransactions: [subscriptionWithoutToken, creditPack], claim: true }))
        .toEqual({ status: 200, body: { restored: 1, linkedElsewhere: 0, nothingFound: 0, pending: 1, notApplied: 0, unclaimed: 0 } });
      expect(await access()).toBe(true);
      expect(appleCalls.map((call) => call.url)).toEqual(['https://api.storekit.apple.com/inApps/v1/transactions/2000000900000001/appAccountToken']);
      expect((await rows()).transactions.map((row) => row.kind)).toEqual(['subscription']);
    });

    it('takes at most ten Restores an hour from one owner', async () => {
      for (let round = 1; round <= 10; round += 1) {
        expect((await post('/app-store/restore', { signedTransactions: [] })).status).toBe(200);
      }
      expect(await post('/app-store/restore', { signedTransactions: [] })).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
    });

    it('counts what it cannot verify as nothing found', async () => {
      const forged = await signAppStoreJws(transactionPayload(), forgedSigningKey());
      expect((await post('/app-store/restore', { signedTransactions: ['not-a-jws', forged] })).body)
        .toEqual({ restored: 0, linkedElsewhere: 0, nothingFound: 2, pending: 0, notApplied: 0, unclaimed: 0 });
      expect((await post('/app-store/restore', { signedTransactions: Array(21).fill('x') })).status).toBe(400);
    });
  });

  describe('web checkout and the Stripe portal', () => {
    it('refuse App Store subscribers and sandbox test accounts', async () => {
      const signedTransaction = await signAppStoreJws(transactionPayload({ appAccountToken: await tokenOf(OWNER) }));
      await post('/app-store/transactions', { signedTransaction });
      await upsertBillingCustomer(db, { clerkUserId: OWNER, stripeCustomerId: 'cus_former', createdAt: iso(), updatedAt: iso() });
      expect(await post('/checkout', { planSlug: 'matrix_starter' })).toMatchObject({ status: 409, body: { code: 'billed_by_app_store' } });
      expect(await post('/portal', {})).toMatchObject({ status: 409, body: { code: 'billed_by_app_store' } });
      expect(await post('/checkout', { planSlug: 'matrix_starter' }, TESTER)).toMatchObject({ status: 409, body: { code: 'unavailable' } });
    });

    it('sell a sandbox test account no AI credit either', async () => {
      const creditCheckout = (as: string) => post('/ai-credit/checkout', { packageId: 'usd_10', requestId: randomUUID() }, as);
      expect(await creditCheckout(TESTER)).toMatchObject({ status: 409, body: { code: 'unavailable' } });
      // Anyone else reaches the checkout's own checks (here: no computer yet).
      expect((await creditCheckout(OTHER)).body.code).toBe('runtime_unavailable');
    });
  });

  describe('capability', () => {
    const configuredEnv = (overrides: NodeJS.ProcessEnv) => ({
      APP_STORE_SERVER_API_KEY: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
        .export({ type: 'pkcs8', format: 'pem' }).toString(),
      APP_STORE_SERVER_KEY_ID: 'ABC123DEF4',
      APP_STORE_ISSUER_ID: '57246542-96fe-1a63-e053-0824d011072a',
      ...overrides,
    });
    const runtime = (runtimeEnv: NodeJS.ProcessEnv) =>
      createAppStoreRuntime({ db, env: runtimeEnv, featureFlags: undefined, backgroundWorkersEnabled: false });

    it('mounts no App Store route while it is off, even with Apple\'s settings present', async () => {
      for (const flag of [undefined, 'false', '1']) {
        const off = await runtime(configuredEnv({ APP_STORE_PURCHASES_ENABLED: flag }));
        expect(off.billing).toBeUndefined();
        const offApp = new Hono();
        offApp.route('/billing', createBillingRoutes({
          db, stripe: unusedStripe, env, resolveClerkUserId: async () => OWNER, now: () => NOW,
          ...(off.billing ? { appStore: off.billing } : {}),
        }));
        for (const route of ['intents', 'transactions', 'restore']) {
          const response = await offApp.request(`/billing/app-store/${route}`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
          });
          expect(response.status).toBe(404);
        }
      }
      const on = await runtime(configuredEnv({ APP_STORE_PURCHASES_ENABLED: 'true' }));
      expect(on.billing?.purchases).toBeDefined();
      await on.shutdown();
    });

    it('asks each owner\'s own flags, plans and credit apart, and keeps both closed until they answer', async () => {
      const asked: Array<[string, string]> = [];
      let values: Record<string, boolean> = { 'app-store-purchases': true, 'app-store-credit-purchases': false };
      const featureFlags: ServerFeatureFlags = {
        configured: true,
        evaluate: async (flag, subject) => {
          asked.push([flag, subject.distinctId]);
          return values[flag];
        },
        onFlagChange: () => () => undefined,
        shutdown: async () => undefined,
      };
      const on = await createAppStoreRuntime({
        db, env: configuredEnv({ APP_STORE_PURCHASES_ENABLED: 'true' }), featureFlags, backgroundWorkersEnabled: false,
      });
      try {
        expect(await on.billing?.canPurchaseInApp?.(OWNER)).toBe(true);
        expect(await on.billing?.canPurchaseCreditInApp?.(OWNER)).toBe(false);
        values = { 'app-store-credit-purchases': true };
        expect(await on.billing?.canPurchaseCreditInApp?.(OTHER)).toBe(true);
        // A flag with no answer (cold start, missing flag) is off.
        expect(await on.billing?.canPurchaseInApp?.(OTHER)).toBe(false);
        expect(asked).toEqual([
          ['app-store-purchases', OWNER], ['app-store-credit-purchases', OWNER],
          ['app-store-credit-purchases', OTHER], ['app-store-purchases', OTHER],
        ]);
      } finally {
        await on.shutdown();
      }
      // No flag client configured: both stay off.
      const unconfigured = await runtime(configuredEnv({ APP_STORE_PURCHASES_ENABLED: 'true' }));
      try {
        expect(await unconfigured.billing?.canPurchaseInApp?.(OWNER)).toBe(false);
        expect(await unconfigured.billing?.canPurchaseCreditInApp?.(OWNER)).toBe(false);
      } finally {
        await unconfigured.shutdown();
      }
    });

    it('fails startup on an API key Apple\'s ES256 tokens cannot use', async () => {
      const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
      await expect(runtime(configuredEnv({ APP_STORE_PURCHASES_ENABLED: 'true', APP_STORE_SERVER_API_KEY: p384 })))
        .rejects.toThrow(AppStoreConfigError);
    });
  });
});
