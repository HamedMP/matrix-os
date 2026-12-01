import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBillingRoutes, type StripeBillingClient } from '../../packages/platform/src/billing-routes.js';
import { insertUserMachine, upsertBillingEntitlement, type PlatformDB } from '../../packages/platform/src/db.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import { createFreeUpgradeRuntime } from '../../packages/platform/src/free-upgrades/runtime.js';
import { createMetalHostsRepository } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import { createPrebillingIntent } from '../../packages/platform/src/prebilling-provisioning-store.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

const owner = 'user_upgrade';
const start = new Date('2026-11-30T11:00:00.000Z');
const holdPath = '/upgrade/hold';
const selection = { planSlug: 'matrix_starter', regionSlug: 'region_fsn1' };
const env = {
  STRIPE_PRICE_MATRIX_STARTER_MONTHLY: 'price_starter',
  STRIPE_PRICE_MATRIX_BUILDER_MONTHLY: 'price_builder',
  STRIPE_PRICE_MATRIX_MAX_MONTHLY: 'price_max',
};

// The hold reserves the exact catalog selection without creating a Stripe checkout
// or changing the machine routing. Exercise production routes and the migrated DB.
describe('Free upgrade quote and hold', () => {
  let db: PlatformDB;
  let now: Date;
  const createCheckoutSession = vi.fn(async () => ({
    id: 'cs_upgrade', url: 'https://checkout.stripe.test/upgrade', expiresAt: '2026-12-01T11:00:00.000Z',
  }));
  const startPreparation = vi.fn(async () => false);
  const stripe = { apiTimeoutMs: 10_000, createCheckoutSession, constructWebhookEvent: JSON.parse } as unknown as StripeBillingClient;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
    now = start;
    vi.clearAllMocks();
    await createMetalHostsRepository(db.kysely).upsert({
      id: 'metal-host', name: 'metal-host', apiUrl: 'https://host.example.test:8443',
      ingressHost: 'host.example.test', status: 'active', memoryCapacityMib: 131072, admissionCeilingMib: 114688,
    });
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  function app({ subject = owner, enabled = true, checkout = false }: {
    subject?: string | null; enabled?: boolean; checkout?: boolean;
  } = {}) {
    return createBillingRoutes({
      db, stripe, env: { ...env, STRIPE_WEBHOOK_SECRET: 'test-secret', MATRIX_CARD_TRIALS_ENABLED: 'true' }, now: () => now, resolveClerkUserId: async () => subject,
      freeUpgradeAdmission: enabled ? async () => true : undefined,
      freeUpgradePrebilling: checkout ? { startPreparation } : undefined,
    });
  }

  function post(path: string, body: object, routes = app()) {
    return routes.request(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
  }

  async function makeFreeOwner() {
    await upsertBillingEntitlement(db, buildFreeEntitlement(owner, now));
    await insertUserMachine(db, {
      machineId: 'free-source', clerkUserId: owner, handle: 'upgrade-owner', status: 'running',
      provisionedAt: now.toISOString(), substrate: 'metal', metalHostId: 'metal-host',
    });
  }

  it.each([
    ['region_fsn1', ['cpx22', 'cpx42', 'cpx52']],
    ['region_nbg1', ['cpx22', 'cpx42', 'cpx52']],
    ['region_hel1', ['cpx22', 'cpx42', 'cpx52']],
    ['region_ash', ['cpx21', 'cpx31', 'cpx41']],
    ['region_hil', ['cpx21', 'cpx31', 'cpx41']],
  ] as const)('quotes all paid plans in %s before any billing call', async (regionSlug, types) => {
    await makeFreeOwner();
    const plans = ['matrix_starter', 'matrix_builder', 'matrix_max'] as const;
    for (const [index, planSlug] of plans.entries()) {
      const response = await post(holdPath, { planSlug, regionSlug });
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        quote: { planSlug, regionSlug, serverType: types[index] },
        expiresAt: new Date(now.getTime() + 30 * 60_000).toISOString(),
      });
      now = new Date(now.getTime() + 30 * 60_000);
    }
    expect(createCheckoutSession).not.toHaveBeenCalled();
    expect(await db.executor.selectFrom('user_machines').select(['machine_id', 'status']).execute())
      .toEqual([{ machine_id: 'free-source', status: 'running' }]);
  });

  it('lets PostHog control admission without an environment toggle', async () => {
    await makeFreeOwner();
    const evaluate = vi.fn<() => Promise<boolean | undefined>>();
    let configured = false;
    const runtime = createFreeUpgradeRuntime({
      db, env, backgroundWorkersEnabled: false,
      flags: { get configured() { return configured; }, evaluate, onFlagChange: () => () => undefined, shutdown: vi.fn() },
      provisioner: { provisionForCheckout: vi.fn() },
      transfer: { run: vi.fn(), retrieveStripeSubscription: vi.fn(), ensureSourceAwake: vi.fn(), suspendSource: vi.fn() },
    });
    const routes = createBillingRoutes({ db, stripe, env, now: () => now, resolveClerkUserId: async () => owner,
      freeUpgradeAdmission: runtime?.admission });
    expect((await post(holdPath, selection, routes)).status).toBe(503);
    configured = true;
    evaluate.mockResolvedValueOnce(undefined).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect((await post(holdPath, selection, routes)).status).toBe(503);
    expect((await post(holdPath, selection, routes)).status).toBe(503);
    expect((await post(holdPath, selection, routes)).status).toBe(201);
    expect(evaluate).toHaveBeenLastCalledWith('free-upgrade-enabled', { distinctId: owner });
  });

  it('returns the same quote for concurrent requests and lets the owner revise it before checkout', async () => {
    await makeFreeOwner();
    const [first, second] = await Promise.all([post(holdPath, selection), post(holdPath, selection)]);
    expect([first.status, second.status].sort()).toEqual([200, 201]);
    const quote = await first.json();
    expect(await second.json()).toEqual(quote);
    expect(quote.quote).toMatchObject({ memoryGb: 4, diskGb: 80, vcpus: 2 });
    const replacement = await post(holdPath, { ...selection, planSlug: 'matrix_builder' });
    expect(replacement.status).toBe(201);
    expect(await replacement.json()).not.toMatchObject({ upgradeId: quote.upgradeId });
  });

  it('requires an authenticated eligible free owner and a strict selection', async () => {
    expect((await post(holdPath, selection, app({ subject: null }))).status).toBe(401);
    expect((await post(holdPath, selection)).status).toBe(409);
    await makeFreeOwner();
    expect((await post(holdPath, selection, app({ enabled: false }))).status).toBe(503);
    expect((await post(holdPath, { ...selection, serverType: 'cpx52' })).status).toBe(400);
    expect((await post(holdPath, { ...selection, regionSlug: 'unknown' })).status).toBe(400);
    expect((await post(holdPath, { ...selection, clerkUserId: 'user_someoneelse' })).status).toBe(400);
    expect(createCheckoutSession).not.toHaveBeenCalled();
  });

  it('keeps status owner-scoped and exposes no payment details', async () => {
    await makeFreeOwner();
    expect((await post(holdPath, selection)).status).toBe(201);
    const pending = await app().request('/upgrade/status');
    expect(pending.headers.get('cache-control')).toBe('no-store');
    expect(await pending.json()).toEqual({ status: 'awaiting_payment', planSlug: 'matrix_starter' });
    expect(await (await app({ subject: 'user_other' }).request('/upgrade/status')).json()).toEqual({ status: 'idle' });
    now = new Date(start.getTime() + 30 * 60_000);
    expect(await (await app().request('/upgrade/status')).json()).toEqual({ status: 'idle' });
  });

  it('lets a replacement Free computer start another upgrade after a prior move', async () => {
    await makeFreeOwner();
    const { upgradeId } = await (await post(holdPath, selection)).json();
    await db.transaction(async trx => {
      await trx.executor.updateTable('free_upgrades').set({ state: 'source_retired' })
        .where('id', '=', upgradeId).execute();
      await trx.executor.updateTable('user_machines').set({ runtime_slot: 'upgrade-source', activation_state: 'awaiting_billing' })
        .where('machine_id', '=', 'free-source').execute();
    });
    expect(await (await app().request('/upgrade/status')).json()).toEqual({ status: 'complete', planSlug: 'matrix_starter' });
    await insertUserMachine(db, {
      machineId: 'replacement-free', clerkUserId: owner, handle: 'upgrade-owner', status: 'running',
      provisionedAt: now.toISOString(), substrate: 'metal', metalHostId: 'metal-host',
    });
    expect(await (await app().request('/upgrade/status')).json()).toEqual({ status: 'idle' });
    expect((await post(holdPath, selection)).status).toBe(201);
  });

  it('does not fall back to ordinary checkout when upgrade fulfillment is unavailable', async () => {
    const response = await post('/checkout', { ...selection, mode: 'upgrade', upgradeId: '83ccbf88-b6d4-4e57-babb-b89999706c77' });
    expect(response.status).toBe(503);
    expect(createCheckoutSession).not.toHaveBeenCalled();
    expect(await db.executor.selectFrom('billing_checkout_attempts').select('id').execute()).toEqual([]);
  });

  async function prepareCheckout() {
    await makeFreeOwner();
    const routes = app({ checkout: true });
    const { upgradeId } = await (await post(holdPath, selection, routes)).json();
    const response = await post('/checkout', { ...selection, mode: 'upgrade', upgradeId }, routes);
    expect(response.status).toBe(200);
    return { routes, upgradeId };
  }

  it('opens the held configuration using the purchase price and no trial after prebilling declines', async () => {
    const { routes, upgradeId } = await prepareCheckout();
    expect(createCheckoutSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      idempotencyKey: upgradeId, freeUpgradeId: upgradeId, priceId: 'price_starter',
      regionSlug: 'region_fsn1', trialPeriodDays: null, allowPromotionCodes: false,
    }));
    expect(startPreparation).toHaveBeenCalledWith(expect.objectContaining({
      upgradeId, owner, serverType: 'cpx22', sessionId: 'cs_upgrade',
    }));
    const repeated = await post('/checkout', { ...selection, mode: 'upgrade', upgradeId }, routes);
    expect(await repeated.json()).toEqual({ url: 'https://checkout.stripe.test/upgrade' });
    expect(createCheckoutSession).toHaveBeenCalledTimes(1);
    const different = await post(holdPath, { ...selection, planSlug: 'matrix_builder' }, routes);
    expect(different.status).toBe(409);
    expect(await different.json()).toEqual({ code: 'checkout_pending' });
    expect(await db.executor.selectFrom('billing_trial_accounts').select('clerk_user_id').execute()).toEqual([]);
    const attempt = await db.executor.selectFrom('billing_checkout_attempts')
      .select(['id', 'server_type', 'region_slug', 'trial_period_days']).executeTakeFirstOrThrow();
    expect(attempt).toEqual({ id: upgradeId, server_type: 'cpx22', region_slug: 'region_fsn1', trial_period_days: null });
  });

  function webhook(routes: ReturnType<typeof app>, type: string, object: object, id: string) {
    const date = now.getTime() / 1000;
    return routes.request('/webhooks/stripe', {
      method: 'POST', headers: { 'stripe-signature': 'provider-signature' },
      body: JSON.stringify({ id, type, created: date, data: { object } }),
    });
  }

  it('waits for both matching payment proofs and ignores a redelivered invoice', async () => {
    const { routes, upgradeId } = await prepareCheckout();
    const metadata = { clerk_user_id: owner, matrix_free_upgrade_id: upgradeId };
    const invoice = {
      id: 'in_first', customer: 'cus_upgrade', status: 'paid', billing_reason: 'subscription_create',
      amount_paid: 2000, amount_remaining: 0, status_transitions: { paid_at: start.getTime() / 1000 },
      parent: { subscription_details: { metadata, subscription: 'sub_upgrade' } },
      lines: { has_more: false, data: [{ quantity: 1, pricing: { price_details: { price: 'price_starter' } } }] },
    };
    const session = {
      id: 'cs_upgrade', customer: 'cus_upgrade', invoice: 'in_first', subscription: 'sub_upgrade',
      mode: 'subscription', status: 'complete', client_reference_id: owner, payment_status: 'paid', metadata,
    };
    const wrongPrice = { ...invoice, lines: { ...invoice.lines, data: [{ ...invoice.lines.data[0],
      pricing: { price_details: { price: 'price_other' } },
    }] } };
    expect((await webhook(routes, 'invoice.paid', wrongPrice, 'evt_wrong_price')).status).toBe(200);
    expect((await webhook(routes, 'checkout.session.completed', session, 'evt_completed')).status).toBe(200);
    expect(await (await routes.request('/upgrade/status')).json()).toEqual({
      status: 'confirming_payment', planSlug: 'matrix_starter',
    });
    const paid = await webhook(routes, 'invoice.paid', invoice, 'evt_paid');
    expect(paid.status).toBe(200);
    expect(await (await routes.request('/upgrade/status')).json()).toEqual({
      status: 'moving', planSlug: 'matrix_starter',
    });
    const beforeDuplicate = await db.executor.selectFrom('free_upgrades').select(['state', 'generation']).execute();
    expect(await (await webhook(routes, 'invoice.paid', invoice, 'evt_paid')).json())
      .toEqual({ received: true, duplicate: true });
    expect(await db.executor.selectFrom('free_upgrades').select(['state', 'generation']).execute()).toEqual(beforeDuplicate);
    expect(await db.executor.selectFrom('billing_entitlements').select('source').execute())
      .toEqual([{ source: 'free' }]);
    expect(await db.executor.selectFrom('billing_subscriptions').select('stripe_subscription_id').execute()).toEqual([]);
  });

  it('releases an unpaid expired checkout and requests staged VPS cleanup', async () => {
    const { routes, upgradeId } = await prepareCheckout();
    const intentId = 'staged-intent';
    await createPrebillingIntent(db, {
      id: intentId, checkoutAttemptId: upgradeId, clerkUserId: owner, runtimeSlot: 'primary',
      planSlug: 'matrix_starter', billingInterval: 'monthly', serverType: 'cpx22', regionSlug: 'region_fsn1',
      developerTools: ['codex'], createdAt: start.toISOString(),
    });
    // Model the VPS registration result through its persisted boundary; no
    // provider API is needed to verify the real prebilling cleanup transaction.
    await insertUserMachine(db, {
      machineId: 'staged-vps', clerkUserId: owner, handle: 'upgrade-owner', runtimeSlot: 'staged',
      status: 'running', activationState: 'awaiting_billing', prebillingIntentId: intentId,
      hetznerServerId: 123, provisionedAt: start.toISOString(),
    });
    await db.executor.updateTable('prebilling_provisioning_intents').set({
      machine_id: 'staged-vps', state: 'ready_waiting_for_billing', stripe_session_id: 'cs_upgrade',
    }).where('id', '=', intentId).execute();
    const expired = await webhook(routes, 'checkout.session.expired', {
      status: 'expired', mode: 'subscription', id: 'cs_upgrade', client_reference_id: owner,
      metadata: { clerk_user_id: owner, matrix_free_upgrade_id: upgradeId },
    }, 'evt_expired');
    expect(expired.status).toBe(200);
    expect(await db.executor.selectFrom('prebilling_provisioning_intents').select('state').execute())
      .toEqual([{ state: 'cleaned' }]);
    expect(await db.executor.selectFrom('user_machines').select(['machine_id', 'status']).orderBy('machine_id').execute())
      .toEqual([{ machine_id: 'free-source', status: 'running' }, { machine_id: 'staged-vps', status: 'deleted' }]);
    expect(await db.executor.selectFrom('provider_deletion_queue').select('provider_server_id').execute())
      .toEqual([{ provider_server_id: 123 }]);
    expect(await db.executor.selectFrom('upgrade_holds').select('upgrade_id').execute()).toEqual([]);
    expect(await db.executor.selectFrom('billing_checkout_attempts').select('status').execute()).toEqual([{ status: 'expired' }]);
    expect(await (await routes.request('/upgrade/status')).json()).toEqual({ status: 'idle' });
  });
});
