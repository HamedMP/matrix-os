import { generateKeyPairSync } from 'node:crypto';
import { Hono } from 'hono';
import type Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eraseOwnerPlatformData } from '../../packages/platform/src/account-deletion/cleanup-data.js';
import { AccountDeletionRepository } from '../../packages/platform/src/account-deletion/repository.js';
import { createAiFundedPolicyRepository } from '../../packages/platform/src/ai-funded-policy-repository.js';
import { createAppStoreApiClient, importAppStoreApiKey } from '../../packages/platform/src/app-store/api-client.js';
import type { AppStoreConfig } from '../../packages/platform/src/app-store/config.js';
import { runAppStoreConflictSweep } from '../../packages/platform/src/app-store/conflict-sweep.js';
import { ensureAppStoreAccountToken } from '../../packages/platform/src/app-store/store.js';
import { applyAppleSubscriptionState } from '../../packages/platform/src/app-store/subscription-state.js';
import { transactionWithPages } from '../../packages/platform/src/app-store/support-pages.js';
import type { AppStoreSubscriptionStatus } from '../../packages/platform/src/app-store/tables.js';
import { takeOverStripeComputer } from '../../packages/platform/src/app-store/takeover.js';
import { createAppStoreVerifier } from '../../packages/platform/src/app-store/verifier.js';
import { getRuntimeAccessDecision, loadRuntimeCatalog } from '../../packages/platform/src/billing.js';
import { resolveEffectiveBillingEntitlementForSlot } from '../../packages/platform/src/billing-entitlement-resolver.js';
import { createBillingRoutes } from '../../packages/platform/src/billing-routes.js';
import { enqueueBillingRuntimeAction } from '../../packages/platform/src/billing-runtime-action-store.js';
import {
  claimCheckoutAttempt,
  getBillingEntitlement,
  insertUserMachine,
  type PlatformDB,
} from '../../packages/platform/src/db.js';
import { createStripeBillingClient } from '../../packages/platform/src/stripe-billing.js';
import {
  signAppStoreJws,
  TEST_APP_APPLE_ID,
  TEST_BUNDLE_ID,
  TEST_ROOT_DER,
  transactionPayload,
} from './app-store-test-chain.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

/**
 * One paid source at a time when Stripe and the App Store race (spec 2796,
 * plan layer E2, double-billing guards), through the real App Store and Stripe
 * webhook routes and Postgres. Stripe is faked at its SDK boundary, Apple's
 * server API is never called, and the resize primitive is faked at the
 * customer VPS service. Faults detected: an owner billed by both, an Apple
 * purchase refused (Apple cannot refund it), a Stripe purchase that provisions
 * or is never refunded, a refund of the wrong invoice or of part of it, a
 * computer suspended by Stripe's cancellation after Apple took it over, a
 * failed refund retried forever or never, a disputed charge retried, a
 * refund result lost to a sweep, a computer resized down, and a computer
 * taken over while its owner is deleting their account. Also: web checkout
 * or a Stripe plan let through while Apple retries a renewal, a refunded
 * Stripe period that grants access once Apple ends, an Apple purchase
 * refused instead of taking over a Stripe plan that failed its payment, a
 * recorded Stripe plan that revives unrefunded, a computer resized or
 * refunded twice by overlapping sweeps, a conflict Stripe cannot act on that
 * never reaches support, a sandbox purchase that refunds a real Stripe plan,
 * a charge of the period left unrefunded, a refund failure that a later
 * payment hides, a Stripe plan refunded although it ended on its own, a sweep
 * whose lease ran out writing over the sweep that took its row, and a row
 * swept again before its backoff ends.
 */

const OWNER = 'user_appstorebuyer';
const OTHER = 'user_appstoreother';
const TESTER = 'user_reviewfresh';
const THIRD = 'user_appstorethird';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const MODEL = 'anthropic/claude-sonnet-5';
const OTID = '2000000900000001';
const PRODUCT = (plan: 'starter' | 'builder' | 'max') => `com.matrixos.mobile.plan.${plan}.monthly`;
const PRICE = { starter: 'price_starter_monthly', builder: 'price_builder_monthly', max: 'price_max_monthly' } as const;
const SERVER = { starter: 'cpx22', builder: 'cpx42', max: 'cpx52' } as const;
const at = (offsetMs = 0) => NOW.getTime() + offsetMs;
const iso = (offsetMs = 0) => new Date(at(offsetMs)).toISOString();
const seconds = (offsetMs = 0) => Math.floor(at(offsetMs) / 1000);
/** Stripe ids are letters and digits after the prefix. */
const sub = (owner: string) => `sub_${owner.replace(/_/g, '')}`;

type Plan = keyof typeof PRICE;
interface FakeInvoice {
  id: string; status: 'paid' | 'open' | 'draft' | 'void'; amount_paid: number; amount_due: number; created: number; billing_reason: string;
}
interface FakeRefund { id: string; status: string; payment_intent: string; metadata: Record<string, string> }

/** The metadata every conflict refund carries, which Stripe returns on the refund and its webhooks. */
const refundMetadata = (subscriptionId: string, round = 0) => ({
  matrix_reason: 'app_store_conflict', matrix_subscription_id: subscriptionId, matrix_refund_round: String(round),
});

/** Stripe's API as the SDK sees it: subscriptions, their invoices, payments and refunds. */
function fakeStripe() {
  const state = {
    subscriptions: new Map<string, string>(),
    invoices: new Map<string, FakeInvoice[]>(),
    /** Invoices paid without a payment Stripe can refund (out of band, or from the customer balance). */
    noPayment: new Set<string>(),
    refundStatus: 'pending',
    refundError: null as string | null,
    refunds: [] as FakeRefund[],
    /** Stripe answers a repeated idempotency key with its first response. */
    replies: new Map<string, FakeRefund>(),
  };
  const sdk = {
    webhooks: { constructEvent: (raw: string) => JSON.parse(raw) },
    subscriptions: {
      retrieve: vi.fn(async (id: string) => ({ id, status: state.subscriptions.get(id) ?? 'active' })),
      cancel: vi.fn(async (id: string) => {
        state.subscriptions.set(id, 'canceled');
        return { id, status: 'canceled' };
      }),
    },
    invoices: {
      list: vi.fn(async ({ subscription }: { subscription: string }) => ({ data: state.invoices.get(subscription) ?? [], has_more: false })),
      voidInvoice: vi.fn(async (id: string) => ({ id, status: 'void' })),
    },
    invoicePayments: {
      list: vi.fn(async ({ invoice }: { invoice: string }) => ({
        data: state.noPayment.has(invoice) ? [] : [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: `pi_${invoice}` } }],
      })),
    },
    refunds: {
      create: vi.fn(async (params: { payment_intent: string; metadata: Record<string, string> }, options: { idempotencyKey: string }) => {
        const reply = state.replies.get(options.idempotencyKey);
        if (reply) return { ...reply };
        if (state.refundError) throw Object.assign(new Error('Stripe refused the refund'), { code: state.refundError });
        const refund = { id: `re_${state.refunds.length + 1}`, status: state.refundStatus, payment_intent: params.payment_intent, metadata: params.metadata };
        state.refunds.push(refund);
        state.replies.set(options.idempotencyKey, { ...refund });
        return { ...refund };
      }),
      list: vi.fn(async ({ payment_intent }: { payment_intent: string }) => ({
        data: state.refunds.filter((refund) => refund.payment_intent === payment_intent).map((refund) => ({ ...refund })),
        has_more: false,
      })),
    },
  };
  /** Stripe moves a refund to a new status; its webhook carries the refund as Stripe now holds it. */
  const moveRefund = (id: string, status: string) => {
    const refund = state.refunds.find((candidate) => candidate.id === id);
    if (!refund) throw new Error(`unknown refund ${id}`);
    refund.status = status;
    return { ...refund, object: 'refund' };
  };
  return { sdk, state, moveRefund };
}

describe('Stripe and App Store purchase races', () => {
  let db: PlatformDB;
  let caller = OWNER;
  let clock = NOW;
  let app: Hono;
  let env: NodeJS.ProcessEnv;
  let stripe: ReturnType<typeof fakeStripe>;
  let resize: ReturnType<typeof vi.fn>;
  let prebilling: { expireCheckout: ReturnType<typeof vi.fn>; authorizeSubscription: ReturnType<typeof vi.fn> };
  let logs: Array<Record<string, unknown>>;
  let eventCount = 0;
  let allowlist: Set<string>;
  let verifier: ReturnType<typeof createAppStoreVerifier>;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    caller = OWNER;
    clock = NOW;
    eventCount = 0;
    logs = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      const line = String(chunk);
      if (line.startsWith('{"severity"')) logs.push(JSON.parse(line) as Record<string, unknown>);
      return true;
    });
    env = {
      STRIPE_PRICE_MATRIX_STARTER_MONTHLY: PRICE.starter,
      STRIPE_PRICE_MATRIX_BUILDER_MONTHLY: PRICE.builder,
      STRIPE_PRICE_MATRIX_MAX_MONTHLY: PRICE.max,
      STRIPE_WEBHOOK_SECRET: 'whsec_test',
    };
    stripe = fakeStripe();
    resize = vi.fn(async (input: { machineId: string; serverType: string }) => ({ ...input, status: 'running' }));
    prebilling = { expireCheckout: vi.fn(async () => undefined), authorizeSubscription: vi.fn() };
    const funded = createAiFundedPolicyRepository({ db, credentialHashSecret: 's'.repeat(32), now: () => clock });
    await funded.updateGlobalPolicy({ expectedRevision: 0, enabled: true, allowedModelIds: [MODEL] });
    const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
      .export({ type: 'pkcs8', format: 'pem' }).toString();
    const apiKey = { privateKeyPem: key, keyId: 'ABC123DEF4', issuerId: '57246542-96fe-1a63-e053-0824d011072a' };
    allowlist = new Set([TESTER]);
    const config: AppStoreConfig = {
      bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID, apiKey, sandboxAllowlist: allowlist, allowXcodeEnvironment: false,
    };
    verifier = createAppStoreVerifier({
      rootCertificates: [TEST_ROOT_DER], bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID,
      allowXcodeEnvironment: false, enableOnlineChecks: false,
    });
    app = new Hono();
    app.route('/billing', createBillingRoutes({
      db,
      stripe: createStripeBillingClient({ secretKey: 'sk_test', stripe: stripe.sdk as unknown as Stripe }),
      env,
      resolveClerkUserId: async () => caller,
      now: () => clock,
      fundedAiRepository: funded,
      // Provisioning before payment: authorizing a subscription would provision a computer.
      prebilling: prebilling as never,
      appStore: {
        canPurchaseInApp: async () => true,
        purchases: {
          config,
          verifier,
          apiClient: createAppStoreApiClient({
            signingKey: await importAppStoreApiKey(key), keyId: apiKey.keyId, issuerId: apiKey.issuerId, bundleId: TEST_BUNDLE_ID,
            fetch: async () => { throw new Error('Apple must not be called'); },
          }),
        },
      },
    }));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await destroyTestPlatformDb(db);
  });

  async function post(path: string, body: unknown, as = OWNER) {
    caller = as;
    const response = await app.request(`/billing${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  }

  async function stripeEvent(type: string, object: Record<string, unknown>) {
    eventCount += 1;
    const response = await app.request('/billing/webhooks/stripe', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=test' },
      body: JSON.stringify({ id: `evt_${eventCount}`, type, created: seconds(eventCount * 1000), data: { object } }),
    });
    return response.status;
  }

  function stripeSubscription(owner: string, plan: Plan, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: sub(owner), customer: `cus_${owner}`, status: 'active', created: seconds(-40 * DAY),
      current_period_end: seconds(20 * DAY),
      metadata: { clerk_user_id: owner, matrix_region_slug: 'region_hel1', matrix_runtime_slot: 'primary' },
      items: { data: [{ price: { id: PRICE[plan], unit_amount: 2000, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } }, quantity: 1 }] },
      ...overrides,
    };
  }

  /** A running computer on a live Stripe plan, with that plan's paid invoices. */
  async function stripeComputer(owner: string, plan: Plan, status = 'running', subscription: Record<string, unknown> = {}) {
    expect(await stripeEvent('customer.subscription.created', stripeSubscription(owner, plan, subscription))).toBe(200);
    expect(await getBillingEntitlement(db, owner)).toMatchObject({ source: 'stripe', planSlug: `matrix_${plan}` });
    stripe.state.invoices.set(sub(owner), [
      { id: `in_${owner}_latest`, status: 'paid', amount_paid: 2000, amount_due: 2000, created: seconds(-10 * DAY), billing_reason: 'subscription_cycle' },
      { id: `in_${owner}_first`, status: 'paid', amount_paid: 2000, amount_due: 2000, created: seconds(-40 * DAY), billing_reason: 'subscription_create' },
    ]);
    const machineId = `machine_${owner}`;
    await insertUserMachine(db, {
      machineId, clerkUserId: owner, handle: owner.replace(/_/g, '-'), status, runtimeSlot: 'primary',
      activationState: 'authorized', imageVersion: 'v1', provisionedAt: iso(-40 * DAY),
      serverType: SERVER[plan], location: 'hel1', hetznerServerId: 1000 + owner.length,
    });
    return machineId;
  }

  async function applePurchase(owner: string, plan: Plan, originalTransactionId = OTID) {
    const appAccountToken = await ensureAppStoreAccountToken(db, owner, NOW);
    return post('/app-store/transactions', {
      signedTransaction: await signAppStoreJws(transactionPayload({
        appAccountToken, productId: PRODUCT(plan), transactionId: originalTransactionId, originalTransactionId,
      })),
    }, owner);
  }

  /**
   * Applies the state Apple holds for a subscription, the step notifications,
   * claims and the reconciler share once they have read it from Apple.
   */
  async function appleState(owner: string, status: AppStoreSubscriptionStatus, originalTransactionId = OTID) {
    const transaction = await verifier.verifyTransaction(await signAppStoreJws(transactionPayload({
      appAccountToken: await ensureAppStoreAccountToken(db, owner, NOW), productId: PRODUCT('starter'),
      transactionId: originalTransactionId, originalTransactionId, signedDate: clock.getTime(),
      ...(status === 'revoked' ? { revocationDate: clock.getTime(), revocationReason: 0 } : {}),
    })));
    return transactionWithPages(db, (trx, pages) => applyAppleSubscriptionState(trx, {
      clerkUserId: owner, runtimeCatalog: loadRuntimeCatalog(env), pages, now: clock,
      state: { transaction, status, autoRenew: status !== 'expired', renewalProductId: null, graceExpiresAt: null, signedAt: clock },
    }));
  }

  const refundEvent = (type: 'refund.updated' | 'refund.failed', id: string, status: string) =>
    stripeEvent(type, stripe.moveRefund(id, status));

  const access = async (owner = OWNER) => getRuntimeAccessDecision(
    await resolveEffectiveBillingEntitlementForSlot(db, owner, clock, 'primary', env), clock).runtimeProxyAllowed;
  const conflict = (subscriptionId: string) => db.executor.selectFrom('app_store_stripe_conflicts').selectAll()
    .where('stripe_subscription_id', '=', subscriptionId).executeTakeFirst();
  const runtimeActions = async () => (await db.executor.selectFrom('billing_runtime_actions')
    .select(['action', 'status', 'reason', 'stripe_subscription_id', 'app_store_original_transaction_id']).orderBy('action', 'desc').execute());
  const sweep = () => runAppStoreConflictSweep({
    db, stripe: createStripeBillingClient({ secretKey: 'sk_test', stripe: stripe.sdk as unknown as Stripe }),
    customerVps: { resize }, now: () => clock,
  });
  const events = () => logs.map((line) => line.event);

  describe('Stripe first', () => {
    it('lets the Apple purchase take over the running computer, then cancels Stripe and refunds the charge of its period in full', async () => {
      const machineId = await stripeComputer(OWNER, 'starter');
      expect(await applePurchase(OWNER, 'starter')).toMatchObject({ status: 200, body: { status: 'active' } });
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({
        source: 'app_store', planSlug: 'matrix_starter', appStoreOriginalTransactionId: OTID,
      });
      expect(await access()).toBe(true);
      expect(await db.executor.selectFrom('app_store_transactions').select('outcome').execute()).toEqual([{ outcome: 'fulfilled' }]);
      expect(await conflict(sub(OWNER))).toMatchObject({
        clerk_user_id: OWNER, direction: 'stripe_first', original_transaction_id: OTID, status: 'pending', resize_server_type: null,
      });
      expect(await db.executor.selectFrom('user_machines').select(['status', 'server_type']).where('machine_id', '=', machineId)
        .executeTakeFirst()).toEqual({ status: 'running', server_type: 'cpx22' });
      // Stripe is called only by the sweep, after the purchase committed.
      expect(stripe.sdk.subscriptions.cancel).not.toHaveBeenCalled();

      await sweep();
      expect(stripe.sdk.subscriptions.cancel).toHaveBeenCalledWith(sub(OWNER), { invoice_now: false, prorate: false },
        { idempotencyKey: `matrix-app-store-conflict-cancel:${sub(OWNER)}` });
      expect(stripe.sdk.refunds.create).toHaveBeenCalledTimes(1);
      expect(stripe.sdk.refunds.create).toHaveBeenCalledWith(
        { payment_intent: `pi_in_${OWNER}_latest`, metadata: refundMetadata(sub(OWNER)) },
        { idempotencyKey: `matrix-app-store-conflict-refund:pi_in_${OWNER}_latest` },
      );
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_pending', refund_id: 're_1', refund_status: 'pending' });
      // Still pending half an hour later: the sweep reads the refund from Stripe and never makes another.
      clock = new Date(NOW.getTime() + 31 * 60_000);
      await sweep();
      expect(stripe.sdk.refunds.list).toHaveBeenLastCalledWith({ payment_intent: `pi_in_${OWNER}_latest`, limit: 100 });
      expect(stripe.sdk.refunds.create).toHaveBeenCalledTimes(1);
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_pending', refund_id: 're_1' });

      // Stripe confirms the refund: the sweep looks again at once and finds nothing left to refund.
      expect(await refundEvent('refund.updated', 're_1', 'succeeded')).toBe(200);
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_pending', refund_status: 'succeeded', next_attempt_at: null });
      await sweep();
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'done' });
      expect(stripe.sdk.refunds.create).toHaveBeenCalledTimes(1);
      // Stripe announces the cancellation: access is untouched.
      expect(await stripeEvent('customer.subscription.deleted', stripeSubscription(OWNER, 'starter', { status: 'canceled' }))).toBe(200);
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'app_store', status: 'active' });
      expect(await access()).toBe(true);
      expect(await runtimeActions()).toEqual([]);
      expect(events()).toContain('app_store.stripe_takeover');

      // Nothing is left to do, and Stripe no longer counts as billing the owner.
      await sweep();
      expect(stripe.sdk.refunds.create).toHaveBeenCalledTimes(1);
      expect((await post('/app-store/intents', {
        kind: 'plan', planSlug: 'matrix_builder', regionSlug: 'region_hel1', originalTransactionId: OTID,
      })).status).toBe(201);
    });

    it('takes over a Stripe plan whose payment failed, cancels Stripe\'s pending suspension, resumes a computer Stripe suspended, and queues nothing on Stripe\'s cancellation', async () => {
      // OWNER's trial ended and its first payment failed: Stripe keeps the plan trialing and suspends the computer a day later.
      await stripeComputer(OWNER, 'starter', 'running', { status: 'trialing', trial_start: seconds(-14 * DAY), trial_end: seconds(-DAY) });
      expect(await stripeEvent('invoice.payment_failed', {
        id: `in_${OWNER}_trial`, created: seconds(-DAY), billing_reason: 'subscription_cycle', amount_due: 2000, amount_paid: 0,
        currency: 'usd', parent: { subscription_details: { subscription: sub(OWNER) } },
      })).toBe(200);
      // OTHER and THIRD stopped paying and their grace period ran out: Stripe suspended their computers.
      const lapsed = { status: 'past_due', current_period_end: seconds(-10 * DAY) };
      await stripeComputer(OTHER, 'starter', 'suspended', lapsed);
      await stripeComputer(THIRD, 'starter', 'suspended', lapsed);
      for (const owner of [OWNER, OTHER, THIRD]) {
        expect(await getBillingEntitlement(db, owner)).toMatchObject({ source: 'stripe' });
        expect(await access(owner)).toBe(false);
      }
      expect(await runtimeActions()).toEqual([
        { action: 'suspend', status: 'queued', reason: 'trial_payment_failed', stripe_subscription_id: sub(OWNER), app_store_original_transaction_id: null },
      ]);
      // Stripe already queued a resume for this computer; it moves to the App Store plan.
      await enqueueBillingRuntimeAction(db, {
        clerkUserId: THIRD, runtimeSlot: 'primary', stripeSubscriptionId: sub(THIRD), action: 'resume',
        reason: 'payment_recovered', executeAfter: iso(), createdAt: iso(),
      });

      expect((await applePurchase(OWNER, 'starter')).body.status).toBe('active');
      expect((await applePurchase(OTHER, 'starter', '2000000900000002')).body.status).toBe('active');
      expect((await applePurchase(THIRD, 'starter', '2000000900000003')).body.status).toBe('active');
      const resumes = [
        { action: 'resume', status: 'queued', reason: 'billing_recovered', stripe_subscription_id: null, app_store_original_transaction_id: '2000000900000002' },
        { action: 'resume', status: 'queued', reason: 'payment_recovered', stripe_subscription_id: null, app_store_original_transaction_id: '2000000900000003' },
      ];
      const sorted = async () => (await runtimeActions()).sort((a, b) => `${a.action}${a.app_store_original_transaction_id}`
        .localeCompare(`${b.action}${b.app_store_original_transaction_id}`));
      expect(await sorted()).toEqual([
        ...resumes,
        { action: 'suspend', status: 'canceled', reason: 'trial_payment_failed', stripe_subscription_id: sub(OWNER), app_store_original_transaction_id: null },
      ]);

      // The trial ended unpaid in Stripe: its cancellation would normally suspend the computer.
      for (const owner of [OWNER, OTHER, THIRD]) {
        expect(await stripeEvent('customer.subscription.deleted', stripeSubscription(owner, 'starter', {
          status: 'canceled', trial_start: seconds(-14 * DAY), trial_end: seconds(-DAY),
        }))).toBe(200);
      }
      expect((await sorted()).filter((row) => row.status === 'queued')).toEqual(resumes);
      expect(await access(OWNER)).toBe(true);
      expect(await access(OTHER)).toBe(true);
      expect(await access(THIRD)).toBe(true);
    });

    it('never takes over a computer whose owner is deleting their account; support decides', async () => {
      await stripeComputer(OWNER, 'starter');
      const secret = 'app-store-takeover-deletion-secret-32b';
      vi.stubEnv('ACCOUNT_DELETION_SECRET', secret);
      await new AccountDeletionRepository(db.kysely, { secret }).accept({ clerkUserId: OWNER, appleTokens: [] }, false);
      expect(await applePurchase(OWNER, 'starter')).toMatchObject({ status: 409, body: { code: 'billed_elsewhere' } });
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'stripe' });
      expect(await conflict(sub(OWNER))).toBeUndefined();
      expect(events()).toContain('app_store.paid_source_conflict');
    });

    it('never overwrites an entitlement that stopped being Stripe\'s before the takeover took the owner lock', async () => {
      await stripeComputer(OWNER, 'starter');
      const stored = await getBillingEntitlement(db, OWNER);
      expect((await applePurchase(OWNER, 'starter')).body.status).toBe('active');
      await db.executor.deleteFrom('app_store_stripe_conflicts').execute();
      const taken = await getBillingEntitlement(db, OWNER);
      // A second App Store plan, read while the owner was still on Stripe.
      const second = { ...taken!, appStoreOriginalTransactionId: '2000000900000002', planSlug: 'matrix_max' as const };
      expect(await db.transaction((trx) => takeOverStripeComputer(trx, {
        clerkUserId: OWNER, entitlement: second, stored: stored!, runtimeCatalog: loadRuntimeCatalog(env), now: clock,
      }))).toBe(false);
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ appStoreOriginalTransactionId: OTID, planSlug: 'matrix_starter' });
      expect(await conflict(sub(OWNER))).toBeUndefined();
    });

    it('resizes the computer up for a larger Apple plan, and keeps a larger computer for a smaller one and pages support', async () => {
      const upgraded = await stripeComputer(OWNER, 'starter');
      const kept = await stripeComputer(OTHER, 'max');
      expect((await applePurchase(OWNER, 'builder')).body.status).toBe('active');
      expect((await applePurchase(OTHER, 'starter', '2000000900000002')).body.status).toBe('active');
      expect(await conflict(sub(OWNER))).toMatchObject({ machine_id: upgraded, resize_server_type: SERVER.builder, resize_status: 'pending' });
      expect(await conflict(sub(OTHER))).toMatchObject({ resize_server_type: null, resize_status: null });
      expect(logs).toContainEqual(expect.objectContaining({
        event: 'app_store.takeover_kept_larger_computer', severity: 'ERROR', alert: 'support', clerkUserId: OTHER,
      }));

      await sweep();
      expect(resize).toHaveBeenCalledTimes(1);
      expect(resize).toHaveBeenCalledWith({ machineId: upgraded, serverType: SERVER.builder });
      expect(await conflict(sub(OWNER))).toMatchObject({ resize_status: 'done' });
      expect(resize).not.toHaveBeenCalledWith(expect.objectContaining({ machineId: kept }));
      await sweep();
      expect(resize).toHaveBeenCalledTimes(1);
    });

    it('retries a failed resize, then leaves it to support without holding up the refund', async () => {
      const machineId = await stripeComputer(OWNER, 'starter');
      await applePurchase(OWNER, 'builder');
      resize.mockRejectedValue(new Error('Machine cannot resize'));
      stripe.state.refundStatus = 'succeeded';
      await sweep();
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'done', resize_status: 'pending' });
      for (let attempt = 2; attempt <= 6; attempt += 1) {
        clock = new Date(at(attempt * 2 * 60 * 60 * 1000));
        await sweep();
      }
      expect(resize).toHaveBeenCalledTimes(5);
      expect(await conflict(sub(OWNER))).toMatchObject({ resize_status: 'failed' });
      expect(logs).toContainEqual(expect.objectContaining({
        event: 'app_store.takeover_resize_failed', severity: 'ERROR', alert: 'support', machineId,
      }));
      expect(await access()).toBe(true);
    });

    it('never resizes or settles twice when another sweep runs while a slow resize holds the first', async () => {
      await stripeComputer(OWNER, 'starter');
      await applePurchase(OWNER, 'builder');
      let started: () => void = () => {};
      let finish: () => void = () => {};
      const resizing = new Promise<void>((resolve) => { started = resolve; });
      resize.mockImplementationOnce((input: { machineId: string; serverType: string }) => {
        started();
        return new Promise((resolve) => { finish = () => resolve({ ...input, status: 'running' }); });
      });
      const first = sweep();
      await resizing;
      const stripeCalls = stripe.sdk.subscriptions.retrieve.mock.calls.length;
      // The resize outlasts the five-minute claim; other workers sweep meanwhile.
      for (const minutes of [6, 12, 25]) {
        clock = new Date(at(minutes * 60_000));
        await sweep();
      }
      expect(resize).toHaveBeenCalledTimes(1);
      expect(stripe.sdk.subscriptions.retrieve).toHaveBeenCalledTimes(stripeCalls);
      finish();
      await first;
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_pending', resize_status: 'done', resize_attempts: 1 });
      expect(events()).not.toContain('app_store.takeover_resize_retry');
    });

    it('leaves a row to the sweep that took it over once its own lease ran out', async () => {
      await stripeComputer(OWNER, 'starter');
      await stripeComputer(OTHER, 'starter');
      await applePurchase(OWNER, 'starter');
      clock = new Date(at(1_000));
      await applePurchase(OTHER, 'starter', '2000000900000002');
      // The first sweep claims both rows, then Stripe stalls on the first past the five-minute claim.
      const retrieve = stripe.sdk.subscriptions.retrieve.getMockImplementation()!;
      let stalled: () => void = () => {};
      let resume: () => void = () => {};
      const stalling = new Promise<void>((resolve) => { stalled = resolve; });
      stripe.sdk.subscriptions.retrieve.mockImplementationOnce(async (id: string) => {
        stalled();
        await new Promise<void>((resolve) => { resume = resolve; });
        return retrieve(id);
      });
      const first = sweep();
      await stalling;
      clock = new Date(at(6 * 60_000));
      await sweep();
      const taken = await conflict(sub(OWNER));
      expect(taken).toMatchObject({ status: 'refund_pending', attempts: 1 });
      resume();
      await first;
      // The first sweep finds its lease gone: it neither writes over OWNER's row nor works on OTHER's again.
      expect(await conflict(sub(OWNER))).toEqual(taken);
      const asked = (id: string) => stripe.sdk.subscriptions.retrieve.mock.calls.filter(([called]) => called === id).length;
      expect(asked(sub(OTHER))).toBe(1);
    });

    it('ends access when Apple ends after a refunded Stripe plan whose period ran past Apple\'s', async () => {
      // Annual Stripe plans: the period Stripe sold ends months after Apple's month.
      const yearly = { current_period_end: seconds(300 * DAY) };
      await stripeComputer(OWNER, 'starter', 'running', yearly);
      await stripeComputer(OTHER, 'starter', 'running', yearly);
      expect((await applePurchase(OWNER, 'starter')).body.status).toBe('active');
      expect((await applePurchase(OTHER, 'starter', '2000000900000002')).body.status).toBe('active');
      stripe.state.refundStatus = 'succeeded';
      await sweep();
      for (const owner of [OWNER, OTHER]) {
        expect(await conflict(sub(owner))).toMatchObject({ status: 'done' });
        // Stripe announces the cancellation with the period it had sold.
        expect(await stripeEvent('customer.subscription.deleted', stripeSubscription(owner, 'starter', { ...yearly, status: 'canceled' }))).toBe(200);
        expect(await access(owner)).toBe(true);
      }
      // Apple refunds one plan and lets the other run out: nothing pays for either computer now.
      clock = new Date(at(DAY));
      expect(await appleState(OWNER, 'revoked')).toBe('applied');
      clock = new Date(at(31 * DAY));
      expect(await appleState(OTHER, 'expired', '2000000900000002')).toBe('applied');
      expect(await access(OWNER)).toBe(false);
      expect(await access(OTHER)).toBe(false);
    });

    it('never lets a sandbox purchase take over or refund a real Stripe plan', async () => {
      const tester = 'user_reviewlater';
      await stripeComputer(tester, 'starter');
      // Added to the sandbox allowlist after subscribing through Stripe.
      allowlist.add(tester);
      const response = await post('/app-store/transactions', {
        signedTransaction: await signAppStoreJws(transactionPayload({
          appAccountToken: await ensureAppStoreAccountToken(db, tester, NOW), productId: PRODUCT('starter'), environment: 'Sandbox',
        })),
      }, tester);
      expect(response).toMatchObject({ status: 409, body: { code: 'billed_elsewhere' } });
      expect(await getBillingEntitlement(db, tester)).toMatchObject({ source: 'stripe' });
      expect(await conflict(sub(tester))).toBeUndefined();
      await sweep();
      expect(stripe.sdk.subscriptions.cancel).not.toHaveBeenCalled();
    });
  });

  describe('Apple first', () => {
    it('provisions nothing for a Stripe checkout that completes after Apple, refunds it in full, and refunds a late payment too', async () => {
      await claimCheckoutAttempt(db, {
        id: 'attempt_late', clerkUserId: OWNER, runtimeSlot: 'primary', planSlug: 'matrix_builder',
        billingInterval: 'monthly', regionSlug: 'region_hel1', createdAt: iso(-60_000),
      });
      await db.executor.updateTable('billing_checkout_attempts').set({ status: 'open', stripe_session_id: 'cs_late' })
        .where('id', '=', 'attempt_late').execute();
      expect((await applePurchase(OWNER, 'builder')).body.status).toBe('active');
      stripe.state.invoices.set('sub_late', [
        { id: 'in_late', status: 'paid', amount_paid: 10000, amount_due: 10000, created: seconds(), billing_reason: 'subscription_create' },
      ]);

      const late = stripeSubscription(OWNER, 'builder', { id: 'sub_late', created: seconds(60_000), metadata: {
        clerk_user_id: OWNER, matrix_region_slug: 'region_hel1', matrix_runtime_slot: 'primary', matrix_prebilling_intent_id: 'intent_late',
      } });
      expect(await stripeEvent('customer.subscription.created', late)).toBe(200);
      expect(await stripeEvent('checkout.session.completed', {
        id: 'cs_late', subscription: 'sub_late', client_reference_id: OWNER, metadata: { clerk_user_id: OWNER },
      })).toBe(200);
      expect(await db.executor.selectFrom('billing_subscriptions').select('stripe_subscription_id').execute()).toEqual([]);
      expect(await db.executor.selectFrom('billing_checkout_attempts').select('status').where('id', '=', 'attempt_late')
        .executeTakeFirst()).toEqual({ status: 'abandoned' });
      expect(prebilling.authorizeSubscription).not.toHaveBeenCalled();
      expect(prebilling.expireCheckout).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        stripeSessionId: 'cs_late', clerkUserId: OWNER,
      }));
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'app_store', appStoreOriginalTransactionId: OTID });
      expect(await conflict('sub_late')).toMatchObject({ clerk_user_id: OWNER, direction: 'apple_first', original_transaction_id: OTID, status: 'pending' });
      expect(await db.executor.selectFrom('app_store_stripe_conflicts').select('stripe_subscription_id').execute()).toHaveLength(1);

      stripe.state.refundStatus = 'succeeded';
      await sweep();
      expect(stripe.sdk.subscriptions.cancel).toHaveBeenCalledWith('sub_late', { invoice_now: false, prorate: false },
        { idempotencyKey: 'matrix-app-store-conflict-cancel:sub_late' });
      expect(stripe.sdk.refunds.create).toHaveBeenCalledWith(
        { payment_intent: 'pi_in_late', metadata: refundMetadata('sub_late') },
        { idempotencyKey: 'matrix-app-store-conflict-refund:pi_in_late' },
      );
      expect(await conflict('sub_late')).toMatchObject({ status: 'done' });
      expect(await access()).toBe(true);

      // Stripe's later events change nothing; a payment Stripe still collected is refunded too.
      expect(await stripeEvent('customer.subscription.deleted', { ...late, status: 'canceled' })).toBe(200);
      expect(await db.executor.selectFrom('billing_subscriptions').select('stripe_subscription_id').execute()).toEqual([]);
      stripe.state.invoices.set('sub_late', [
        { id: 'in_late_again', status: 'paid', amount_paid: 10000, amount_due: 10000, created: seconds(DAY), billing_reason: 'subscription_cycle' },
        { id: 'in_late', status: 'paid', amount_paid: 10000, amount_due: 10000, created: seconds(), billing_reason: 'subscription_create' },
      ]);
      expect(await stripeEvent('invoice.paid', {
        id: 'in_late_again', created: seconds(DAY), amount_due: 10000, amount_paid: 10000, currency: 'usd',
        parent: { subscription_details: { subscription: 'sub_late' } },
      })).toBe(200);
      expect(await conflict('sub_late')).toMatchObject({ status: 'pending' });
      await sweep();
      expect(stripe.sdk.refunds.create).toHaveBeenCalledTimes(2);
      expect(stripe.sdk.refunds.create).toHaveBeenLastCalledWith(
        { payment_intent: 'pi_in_late_again', metadata: refundMetadata('sub_late') },
        { idempotencyKey: 'matrix-app-store-conflict-refund:pi_in_late_again' },
      );
      expect(await conflict('sub_late')).toMatchObject({ status: 'done' });
    });

    it('refuses web checkout and refunds a Stripe plan while Apple retries a failed renewal', async () => {
      expect((await applePurchase(OWNER, 'starter')).body.status).toBe('active');
      clock = new Date(at(DAY));
      expect(await appleState(OWNER, 'billing_retry')).toBe('applied');
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'app_store', status: 'past_due', gracePeriodEndsAt: null });
      expect(await access()).toBe(false);
      // Apple may still collect the renewal, so web checkout stays closed.
      expect(await post('/checkout', { planSlug: 'matrix_starter' })).toMatchObject({ status: 409, body: { code: 'billed_by_app_store' } });
      // A checkout opened before then completes anyway: never recorded, and refunded.
      stripe.state.invoices.set(sub(OWNER), [
        { id: 'in_retry', status: 'paid', amount_paid: 2000, amount_due: 2000, created: seconds(DAY), billing_reason: 'subscription_create' },
      ]);
      expect(await stripeEvent('customer.subscription.created', stripeSubscription(OWNER, 'starter', { created: seconds(DAY) }))).toBe(200);
      expect(await db.executor.selectFrom('billing_subscriptions').select('stripe_subscription_id').execute()).toEqual([]);
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'app_store', status: 'past_due' });
      expect(await conflict(sub(OWNER))).toMatchObject({ direction: 'apple_first', original_transaction_id: OTID, status: 'pending' });
      await sweep();
      expect(stripe.sdk.refunds.create).toHaveBeenCalledWith(expect.objectContaining({ payment_intent: 'pi_in_retry' }), expect.anything());
    });

    it('refunds a recorded Stripe plan that comes back to life after the owner moved to the App Store', async () => {
      await stripeComputer(OWNER, 'starter');
      // Stripe gave up collecting, and the owner bought through Apple instead.
      expect(await stripeEvent('customer.subscription.updated', stripeSubscription(OWNER, 'starter', { status: 'unpaid' }))).toBe(200);
      expect((await applePurchase(OWNER, 'starter')).body.status).toBe('active');
      expect(await conflict(sub(OWNER))).toBeUndefined();
      // Then the owner paid Stripe's dunning invoice: both would bill.
      expect(await stripeEvent('customer.subscription.updated', stripeSubscription(OWNER, 'starter', { status: 'active' }))).toBe(200);
      expect(await conflict(sub(OWNER))).toMatchObject({ direction: 'apple_first', original_transaction_id: OTID, status: 'pending' });
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'app_store', appStoreOriginalTransactionId: OTID });
      stripe.state.refundStatus = 'succeeded';
      await sweep();
      expect(stripe.state.subscriptions.get(sub(OWNER))).toBe('canceled');
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'done' });
      expect(await access()).toBe(true);
    });

    it('never refunds a Stripe plan that ends on its own after the owner moved to the App Store', async () => {
      await stripeComputer(OWNER, 'starter');
      expect(await stripeEvent('customer.subscription.updated', stripeSubscription(OWNER, 'starter', { status: 'unpaid' }))).toBe(200);
      expect((await applePurchase(OWNER, 'starter')).body.status).toBe('active');
      // Stripe's dunning then gives up and cancels: the period it collected was the owner's to use.
      expect(await stripeEvent('customer.subscription.deleted', stripeSubscription(OWNER, 'starter', { status: 'canceled' }))).toBe(200);
      expect(await conflict(sub(OWNER))).toBeUndefined();
      await sweep();
      expect(stripe.sdk.refunds.create).not.toHaveBeenCalled();
      expect(await getBillingEntitlement(db, OWNER)).toMatchObject({ source: 'app_store' });
    });

    it('refunds a Stripe subscription that reaches a sandbox test account, which never holds Stripe plans', async () => {
      stripe.state.invoices.set(sub(TESTER), [
        { id: 'in_tester', status: 'paid', amount_paid: 2000, amount_due: 2000, created: seconds(), billing_reason: 'subscription_create' },
      ]);
      expect(await stripeEvent('customer.subscription.created', stripeSubscription(TESTER, 'starter', { created: seconds() }))).toBe(200);
      expect(await getBillingEntitlement(db, TESTER)).toBeUndefined();
      expect(await db.executor.selectFrom('billing_subscriptions').select('stripe_subscription_id').execute()).toEqual([]);
      expect(await conflict(sub(TESTER))).toMatchObject({ clerk_user_id: TESTER, direction: 'test_account', original_transaction_id: null });
      // Real money reached a test account: support hears of it, even though the refund is automatic.
      expect(logs).toContainEqual(expect.objectContaining({
        event: 'app_store.test_account_stripe_payment', severity: 'ERROR', alert: 'support', clerkUserId: TESTER,
      }));
      await sweep();
      expect(stripe.sdk.refunds.create).toHaveBeenCalledWith(
        { payment_intent: 'pi_in_tester', metadata: refundMetadata(sub(TESTER)) },
        { idempotencyKey: 'matrix-app-store-conflict-refund:pi_in_tester' },
      );
    });

    it('leaves alone a recorded Stripe plan for another computer, which the App Store never bills', async () => {
      const studio = (status: string) => stripeSubscription(OWNER, 'builder', {
        id: 'sub_studio', status, metadata: { clerk_user_id: OWNER, matrix_region_slug: 'region_hel1', matrix_runtime_slot: 'studio' },
      });
      expect(await stripeEvent('customer.subscription.created', studio('active'))).toBe(200);
      expect((await applePurchase(OWNER, 'starter')).body.status).toBe('active');
      expect(await stripeEvent('customer.subscription.updated', studio('unpaid'))).toBe(200);
      expect(await stripeEvent('customer.subscription.updated', studio('active'))).toBe(200);
      expect(await conflict('sub_studio')).toBeUndefined();
      expect(await db.executor.selectFrom('billing_subscriptions').select(['stripe_subscription_id', 'status']).execute())
        .toEqual([{ stripe_subscription_id: 'sub_studio', status: 'active' }]);
    });
  });

  describe('refunds', () => {
    it('retries a failed refund for three rounds, then leaves it to support; access never depends on it', async () => {
      await stripeComputer(OWNER, 'starter');
      await applePurchase(OWNER, 'starter');
      stripe.state.refundStatus = 'failed';
      for (let round = 0; round <= 4; round += 1) await sweep();
      expect(stripe.sdk.refunds.create.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
        { idempotencyKey: `matrix-app-store-conflict-refund:pi_in_${OWNER}_latest` },
        { idempotencyKey: `matrix-app-store-conflict-refund:pi_in_${OWNER}_latest:1` },
        { idempotencyKey: `matrix-app-store-conflict-refund:pi_in_${OWNER}_latest:2` },
        { idempotencyKey: `matrix-app-store-conflict-refund:pi_in_${OWNER}_latest:3` },
      ]);
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_failed', refund_round: 3 });
      expect(logs.filter((line) => line.event === 'app_store.stripe_conflict_refund_failed'
        && line.severity === 'ERROR' && line.alert === 'support')).toHaveLength(4);
      // The cancellation stands regardless.
      expect(stripe.state.subscriptions.get(sub(OWNER))).toBe('canceled');
      expect(await access()).toBe(true);
    });

    it('keeps a refund failure Stripe announces while the sweep is reading that refund', async () => {
      await stripeComputer(OWNER, 'starter');
      await applePurchase(OWNER, 'starter');
      await sweep();
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_pending', refund_id: 're_1' });
      // Stripe still lists the refund as pending to the sweep, but its webhook lands first with the failure.
      stripe.sdk.refunds.list.mockImplementationOnce(async ({ payment_intent }: { payment_intent: string }) => {
        const listed = stripe.state.refunds.filter((refund) => refund.payment_intent === payment_intent).map((refund) => ({ ...refund }));
        expect(await refundEvent('refund.failed', 're_1', 'failed')).toBe(200);
        return { data: listed, has_more: false };
      });
      clock = new Date(NOW.getTime() + 31 * 60_000);
      await sweep();
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_failed', refund_status: 'failed', refund_round: 0, lease_until: null, next_attempt_at: null });
    });

    it('sends a refund that fails later in Stripe back to the sweep, and a disputed charge straight to support', async () => {
      await stripeComputer(OWNER, 'starter');
      await stripeComputer(OTHER, 'starter');
      await applePurchase(OWNER, 'starter');
      await applePurchase(OTHER, 'starter', '2000000900000002');
      await sweep();
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_pending', refund_id: 're_1' });
      expect(await refundEvent('refund.failed', 're_1', 'failed')).toBe(200);
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_failed', refund_round: 0 });
      expect(logs).toContainEqual(expect.objectContaining({ event: 'app_store.stripe_conflict_refund_failed', source: 'webhook' }));

      stripe.state.refundError = 'charge_disputed';
      await sweep();
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_failed', refund_round: 3 });
      expect(logs).toContainEqual(expect.objectContaining({
        event: 'app_store.stripe_conflict_refund_failed', source: 'dispute', alert: 'support', clerkUserId: OWNER,
      }));
      const calls = stripe.sdk.refunds.create.mock.calls.length;
      await sweep();
      expect(stripe.sdk.refunds.create.mock.calls.length).toBe(calls);
    });

    it('leaves a conflict Stripe cannot act on to support at once, and retries a passing failure without paging', async () => {
      await stripeComputer(OWNER, 'starter');
      await stripeComputer(OTHER, 'starter');
      await applePurchase(OWNER, 'starter');
      await applePurchase(OTHER, 'starter', '2000000900000002');
      // Stripe no longer knows OWNER's subscription; OTHER's call fails on the network.
      stripe.sdk.subscriptions.retrieve.mockImplementation(async (id: string) => {
        if (id === sub(OWNER)) {
          throw Object.assign(new Error('No such subscription'), { type: 'StripeInvalidRequestError', statusCode: 404, code: 'resource_missing' });
        }
        throw Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' });
      });
      await sweep();
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_failed', refund_round: 3 });
      expect(logs).toContainEqual(expect.objectContaining({
        event: 'app_store.stripe_conflict_refund_failed', source: 'stripe_error', alert: 'support', clerkUserId: OWNER,
      }));
      expect(await conflict(sub(OTHER))).toMatchObject({ status: 'pending', attempts: 1 });
      expect(logs.filter((line) => line.alert === 'support' && line.clerkUserId === OTHER)).toEqual([]);
      // Not due again before its backoff ends: a sweep a minute later leaves it alone.
      clock = new Date(at(60_000));
      await sweep();
      clock = new Date(at(2 * 60 * 60_000));
      await sweep();
      const asked = (id: string) => stripe.sdk.subscriptions.retrieve.mock.calls.filter(([called]) => called === id).length;
      expect(asked(sub(OWNER))).toBe(1);
      expect(asked(sub(OTHER))).toBe(2);
    });

    it('leaves a paid invoice with no payment to refund to support instead of waiting for it forever', async () => {
      await stripeComputer(OWNER, 'starter');
      await applePurchase(OWNER, 'starter');
      stripe.state.noPayment.add(`in_${OWNER}_latest`);
      await sweep();
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_failed', refund_round: 3 });
      expect(logs).toContainEqual(expect.objectContaining({
        event: 'app_store.stripe_conflict_refund_failed', source: 'no_payment', alert: 'support', clerkUserId: OWNER,
      }));
      expect(stripe.sdk.refunds.create).not.toHaveBeenCalled();
      clock = new Date(at(2 * 60 * 60_000));
      await sweep();
      expect(stripe.sdk.invoices.list).toHaveBeenCalledTimes(1);
    });

    it('refunds every charge of the period the conflict began in, including a plan change paid after the renewal', async () => {
      await stripeComputer(OWNER, 'starter');
      stripe.state.invoices.set(sub(OWNER), [
        { id: 'in_upgrade', status: 'paid', amount_paid: 1500, amount_due: 1500, created: seconds(-5 * DAY), billing_reason: 'subscription_update' },
        { id: 'in_renewal', status: 'paid', amount_paid: 2000, amount_due: 2000, created: seconds(-10 * DAY), billing_reason: 'subscription_cycle' },
        { id: 'in_before', status: 'paid', amount_paid: 2000, amount_due: 2000, created: seconds(-40 * DAY), billing_reason: 'subscription_create' },
      ]);
      await applePurchase(OWNER, 'starter');
      // Stripe could not be reached for a day and collected the next renewal meanwhile: the period stays the
      // one the conflict began in, and that renewal is refunded with it.
      stripe.state.invoices.get(sub(OWNER))!.unshift(
        { id: 'in_next', status: 'paid', amount_paid: 2000, amount_due: 2000, created: seconds(DAY), billing_reason: 'subscription_cycle' },
      );
      clock = new Date(at(DAY + 60_000));
      stripe.state.refundStatus = 'succeeded';
      await sweep();
      const refunded = () => stripe.sdk.refunds.create.mock.calls.map((call) => (call as unknown as [{ payment_intent: string }])[0].payment_intent);
      expect(refunded().sort()).toEqual(['pi_in_next', 'pi_in_renewal', 'pi_in_upgrade']);
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'done' });
      // A renewal Stripe still collected later is refunded too, and the charges before stay refunded once.
      clock = new Date(at(31 * DAY));
      stripe.state.invoices.get(sub(OWNER))!.unshift(
        { id: 'in_after', status: 'paid', amount_paid: 2000, amount_due: 2000, created: seconds(31 * DAY), billing_reason: 'subscription_cycle' },
      );
      expect(await stripeEvent('invoice.paid', {
        id: 'in_after', created: seconds(31 * DAY), billing_reason: 'subscription_cycle', amount_due: 2000, amount_paid: 2000, currency: 'usd',
        parent: { subscription_details: { subscription: sub(OWNER) } },
      })).toBe(200);
      await sweep();
      expect(refunded().sort()).toEqual(['pi_in_after', 'pi_in_next', 'pi_in_renewal', 'pi_in_upgrade']);
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'done' });
    });

    it('hears of any of its refunds failing, not only the one it reports, and never of an earlier round again', async () => {
      await stripeComputer(OWNER, 'starter');
      await applePurchase(OWNER, 'starter');
      await sweep();
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_pending', refund_id: 're_1' });
      // Stripe collected the next renewal before the cancellation took effect: the conflict is re-armed.
      stripe.state.invoices.get(sub(OWNER))!.unshift(
        { id: `in_${OWNER}_next`, status: 'paid', amount_paid: 2000, amount_due: 2000, created: seconds(DAY), billing_reason: 'subscription_cycle' },
      );
      expect(await stripeEvent('invoice.paid', {
        id: `in_${OWNER}_next`, created: seconds(DAY), billing_reason: 'subscription_cycle', amount_due: 2000, amount_paid: 2000,
        currency: 'usd', parent: { subscription_details: { subscription: sub(OWNER) } },
      })).toBe(200);
      await sweep();
      expect(stripe.sdk.refunds.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ payment_intent: `pi_in_${OWNER}_next` }), expect.anything());
      // The row still reports the first refund when the second one fails in Stripe.
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_pending', refund_id: 're_1' });
      expect(await refundEvent('refund.failed', 're_2', 'failed')).toBe(200);
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_failed', refund_round: 0 });
      expect(logs).toContainEqual(expect.objectContaining({
        event: 'app_store.stripe_conflict_refund_failed', source: 'webhook', alert: 'support', clerkUserId: OWNER,
      }));
      // The next round refunds that charge again and leaves the first, still pending refund alone.
      await sweep();
      expect(stripe.sdk.refunds.create).toHaveBeenCalledTimes(3);
      expect(stripe.sdk.refunds.create).toHaveBeenLastCalledWith(
        { payment_intent: `pi_in_${OWNER}_next`, metadata: refundMetadata(sub(OWNER), 1) },
        { idempotencyKey: `matrix-app-store-conflict-refund:pi_in_${OWNER}_next:1` },
      );
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_pending', refund_round: 1 });
      // Stripe sends the earlier round's failure again: the new round stands.
      expect(await refundEvent('refund.failed', 're_2', 'failed')).toBe(200);
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_pending', refund_round: 1 });
    });

    it('keeps refunding after the owner deletes their account, and drops the resize with the computer', async () => {
      const machineId = await stripeComputer(OWNER, 'starter');
      await applePurchase(OWNER, 'builder');
      expect(await conflict(sub(OWNER))).toMatchObject({ resize_status: 'pending' });
      // Account deletion removes the computer before it erases the owner's rows.
      await db.executor.updateTable('user_machines').set({ status: 'deleted', deleted_at: iso() })
        .where('machine_id', '=', machineId).execute();
      await eraseOwnerPlatformData(db, OWNER);
      expect(await conflict(sub(OWNER))).toMatchObject({
        clerk_user_id: null, status: 'pending', machine_id: null, resize_server_type: null, resize_status: null,
      });
      await sweep();
      expect(stripe.sdk.refunds.create).toHaveBeenCalledTimes(1);
      expect(resize).not.toHaveBeenCalled();
      expect(await conflict(sub(OWNER))).toMatchObject({ status: 'refund_pending' });
    });
  });
});
