import { getMatrixBillingDefaultPlanSlug, MatrixBillingStatusSchema } from '@matrix-os/contracts';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBillingRoutes, type StripeBillingClient } from '../../packages/platform/src/billing-routes.js';
import { claimCardTrialCheckoutAttempt, claimCheckoutAttempt, getLatestCheckoutAttempt, insertCheckoutAttempt, type PlatformDB } from '../../packages/platform/src/db.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

const env = {
  MATRIX_CARD_TRIALS_ENABLED: 'true',
  STRIPE_PRICE_MATRIX_STARTER_MONTHLY: 'price_starter',
  STRIPE_PRICE_MATRIX_BUILDER_MONTHLY: 'price_builder',
  STRIPE_PRICE_MATRIX_MAX_MONTHLY: 'price_max',
};

describe('Starter-only trial checkout', () => {
  let db: PlatformDB;
  let stripe: StripeBillingClient;
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    stripe = {
      apiTimeoutMs: 10_000,
      createCheckoutSession: vi.fn().mockResolvedValue({ id: 'cs_trial', url: 'https://checkout.stripe.test/trial' }),
      retrieveCheckoutSession: vi.fn(), retrieveRecurringPrice: vi.fn(),
      createPortalSession: vi.fn(), constructWebhookEvent: vi.fn(),
    };
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });
  function app(
    extraEnv: NodeJS.ProcessEnv = {},
    flags?: Parameters<typeof createBillingRoutes>[0]['flags'],
    builderAvailability?: Parameters<typeof createBillingRoutes>[0]['builderAvailability'],
  ) {
    return new Hono().route('/billing', createBillingRoutes({
      db, stripe, env: { ...env, ...extraEnv }, resolveClerkUserId: async () => 'user_trial',
      now: () => new Date('2026-10-18T10:00:00.000Z'), ...(flags ? { flags } : {}),
      ...(builderAvailability ? { builderAvailability } : {}),
    }));
  }
  const LIFECYCLE = { MATRIX_FLAGS: 'studio_v2,studio_v2_lifecycle' };
  function fakeFlags(value: boolean | undefined) {
    return { configured: true, evaluate: vi.fn(async () => value), onFlagChange: () => () => undefined, shutdown: async () => undefined };
  }
  // Spec 2792 LC-6 (Codex review P1): Studio v2 has no card trials, whatever
  // MATRIX_CARD_TRIALS_ENABLED says. Faults caught: the status route offering a
  // trial, or checkout creating one at Stripe, for a lifecycle owner.
  it.each(['matrix_starter', 'matrix_builder'])('offers and creates no card trial on %s while the lifecycle switch is on for the owner', async (plan) => {
    const application = app(LIFECYCLE);
    const status = await (await application.request('/billing/status?trialOfferVersion=2')).json();
    expect(status.trialOffer).toMatchObject({ eligible: false, eligiblePlanSlugs: [], durationDaysByPlan: {} });
    expect((await (await application.request('/billing/status')).json()).trialOffer.eligible).toBe(false);
    expect((await checkout(application, plan)).status).toBe(200);
    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(expect.objectContaining({ trialPeriodDays: null, paymentMethodMode: 'dynamic' }));
    await expect(getLatestCheckoutAttempt(db, 'user_trial')).resolves.toMatchObject({ trialPeriodDays: null });
  });
  it('follows the PostHog switch for the owner: off keeps the trial, on removes it', async () => {
    const off = fakeFlags(false);
    const before = app(LIFECYCLE, off);
    expect((await (await before.request('/billing/status')).json()).trialOffer.eligible).toBe(true);
    expect(off.evaluate).toHaveBeenCalledWith('studio-v2-lifecycle', { distinctId: 'user_trial' });
    const after = app(LIFECYCLE, fakeFlags(true));
    expect((await (await after.request('/billing/status')).json()).trialOffer.eligible).toBe(false);
    expect((await checkout(after, 'matrix_builder')).status).toBe(200);
    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(expect.objectContaining({ trialPeriodDays: null }));
  });
  it('defaults the no-trial picker to Starter when checkout waitlists the metal Builder', async () => {
    const statusPath = '/billing/status?trialOfferVersion=2';
    const headers = { 'x-matrix-billing-default-plan': '1' };
    const studio = app({ ...LIFECYCLE, MATRIX_RUNTIME_CATALOG: 'studio-v2' });
    const status = MatrixBillingStatusSchema.parse(await (await studio.request(statusPath, { headers })).json());
    expect(status.trialOffer.eligible).toBe(false);
    expect(getMatrixBillingDefaultPlanSlug(status.trialOffer)).toBe('matrix_starter');

    const builder = await checkout(studio, 'matrix_builder');
    expect(builder.status).toBe(409);
    await expect(builder.json()).resolves.toEqual({ error: 'builder_waitlist' });
    expect((await checkout(studio, getMatrixBillingDefaultPlanSlug(status.trialOffer))).status).toBe(200);

    const legacy = await (await studio.request(statusPath)).json();
    expect(legacy.trialOffer).not.toHaveProperty('defaultPlanSlug');
    const current = MatrixBillingStatusSchema.parse(await (await app(LIFECYCLE).request(statusPath, { headers })).json());
    expect(getMatrixBillingDefaultPlanSlug(current.trialOffer)).toBe('matrix_builder');
  });

  // Fault caught: the picker steering every owner to Starter while the metal
  // Builder has room and checkout would sell it.
  it('keeps the Builder default while the metal Builder has room', async () => {
    const statusPath = '/billing/status?trialOfferVersion=2';
    const headers = { 'x-matrix-billing-default-plan': '1' };
    const studio = app({ ...LIFECYCLE, MATRIX_RUNTIME_CATALOG: 'studio-v2' }, undefined, async () => 'available');
    const status = MatrixBillingStatusSchema.parse(await (await studio.request(statusPath, { headers })).json());
    expect(getMatrixBillingDefaultPlanSlug(status.trialOffer)).toBe('matrix_builder');

    const full = app({ ...LIFECYCLE, MATRIX_RUNTIME_CATALOG: 'studio-v2' }, undefined, async () => 'waitlist');
    const waitlisted = MatrixBillingStatusSchema.parse(await (await full.request(statusPath, { headers })).json());
    expect(getMatrixBillingDefaultPlanSlug(waitlisted.trialOffer)).toBe('matrix_starter');
  });

  it('still honors a trial checkout reserved before the lifecycle switch turned on', async () => {
    await claimCardTrialCheckoutAttempt(db, {
      id: 'attempt_before_switch', clerkUserId: 'user_trial', runtimeSlot: 'primary',
      planSlug: 'matrix_builder', billingInterval: 'monthly', regionSlug: 'region_fsn1',
      serverType: 'cpx42', developerTools: ['codex', 'claude-code', 'opencode', 'pi'],
      createdAt: '2026-10-18T09:59:59.000Z',
    }, 3);
    const application = app(LIFECYCLE);
    expect((await checkout(application, 'matrix_builder')).status).toBe(200);
    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(expect.objectContaining({ trialPeriodDays: 3 }));
  });
  function checkout(application: Hono, planSlug: string, runtimeSlot = 'primary') {
    return application.request('/billing/checkout', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ planSlug, runtimeSlot, regionSlug: 'region_fsn1' }),
    });
  }
  it('offers and persists fourteen days on Starter by default', async () => {
    const application = app();
    await expect((await application.request('/billing/status?trialOfferVersion=2')).json()).resolves.toMatchObject({
      trialOffer: { eligible: true, durationDays: 3, eligiblePlanSlugs: ['matrix_starter', 'matrix_builder', 'matrix_max'], durationDaysByPlan: { matrix_starter: 14, matrix_builder: 3, matrix_max: 3 } },
    });
    expect((await checkout(application, 'matrix_starter')).status).toBe(200);
    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(expect.objectContaining({ trialPeriodDays: 14, paymentMethodMode: 'card_required' }));
    await expect(getLatestCheckoutAttempt(db, 'user_trial')).resolves.toMatchObject({ trialPeriodDays: 14 });
    await expect((await application.request('/billing/status?trialOfferVersion=2')).json()).resolves.toMatchObject({
      trialOffer: { eligible: true, durationDays: 14, eligiblePlanSlugs: ['matrix_starter'],
        durationDaysByPlan: { matrix_starter: 14 } },
      activeCheckout: { status: 'open', planSlug: 'matrix_starter', interval: 'monthly', regionSlug: 'region_fsn1' },
    });
  });
  it.each([{ duration: null, reserved: false }, { duration: 7, reserved: false }, { duration: 7, reserved: true }])(
    'uses the current policy for an expired legacy $duration-day checkout (reserved=$reserved)', async ({ duration, reserved }) => {
      await insertCheckoutAttempt(db, {
        id: 'expired_legacy', clerkUserId: 'user_trial', stripeSessionId: 'cs_expired',
        trialPeriodDays: duration, createdAt: '2026-10-17T09:59:59.000Z',
      });
      if (reserved) {
        await db.executor.insertInto('billing_trial_accounts').values({
          clerk_user_id: 'user_trial', trial_checkout_attempt_id: 'expired_legacy',
          consumed_at: null, updated_at: '2026-10-17T09:59:59.000Z',
        }).execute();
      }
      expect((await checkout(app(), 'matrix_starter')).status).toBe(200);
      expect(stripe.createCheckoutSession).toHaveBeenCalledWith(expect.objectContaining({
        trialPeriodDays: 14, paymentMethodMode: 'card_required',
      }));
      await expect(getLatestCheckoutAttempt(db, 'user_trial')).resolves.toMatchObject({ trialPeriodDays: 14 });
  });
  it('keeps the legacy status payload parseable by installed clients', async () => {
    const response = await app().request('/billing/status');
    const body = await response.json();
    expect(body.trialOffer).toEqual({ eligible: true, durationDays: 3 });
  });
  it('rejects unknown trial offer protocol versions', async () => {
    expect((await app().request('/billing/status?trialOfferVersion=3')).status).toBe(400);
  });
  it.each(['matrix_builder', 'matrix_max'])('keeps the three-day trial on %s', async (plan) => {
    // Max is sold only behind large-plan-sales (Hamed, 2026-12-08); the trial rules still apply when it is.
    const largePlans = { configured: true, evaluate: vi.fn(async (flag: string) => flag === 'large-plan-sales'), onFlagChange: () => () => undefined, shutdown: async () => undefined };
    expect((await checkout(app({}, largePlans as never), plan)).status).toBe(200);
    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(expect.objectContaining({ trialPeriodDays: 3, paymentMethodMode: 'card_required' }));
  });
  it('supports a configured Starter duration without changing the other plans', async () => {
    expect((await checkout(app({ MATRIX_STARTER_TRIAL_DAYS: '21' }), 'matrix_starter')).status).toBe(200);
    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(expect.objectContaining({ trialPeriodDays: 21 }));
  });
  it.each(['0', '31', 'bad', '1.5', ' 14 '])('rejects invalid Starter duration %s at startup', (value) => {
    expect(() => app({ MATRIX_STARTER_TRIAL_DAYS: value })).toThrow('MATRIX_STARTER_TRIAL_DAYS must be an integer from 1 to 30');
  });
  it('does not extend trials to additional Starter computers', async () => {
    expect((await checkout(app(), 'matrix_starter', 'studio')).status).toBe(200);
    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(expect.objectContaining({ trialPeriodDays: null }));
  });
  it('honors an already reserved Builder trial after policy withdrawal', async () => {
    await claimCardTrialCheckoutAttempt(db, {
      id: 'attempt_legacy', clerkUserId: 'user_trial', runtimeSlot: 'primary',
      planSlug: 'matrix_builder', billingInterval: 'monthly', regionSlug: 'region_fsn1',
      serverType: 'cpx42', developerTools: ['codex', 'claude-code', 'opencode', 'pi'],
      createdAt: '2026-10-18T09:59:59.000Z',
    }, 3);
    const application = app({ MATRIX_CARD_TRIALS_ENABLED: 'false' });
    await expect((await application.request('/billing/status?trialOfferVersion=2')).json()).resolves.toMatchObject({
      trialOffer: { eligible: true, durationDays: 3, eligiblePlanSlugs: ['matrix_builder'] },
      activeCheckout: { status: 'creating', planSlug: 'matrix_builder', interval: 'monthly',
        regionSlug: 'region_fsn1', developerTools: ['codex', 'claude-code', 'opencode', 'pi'] },
    });
    expect((await checkout(application, 'matrix_builder')).status).toBe(200);
    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(expect.objectContaining({ trialPeriodDays: 3 }));
  });
  it.each([null, 7])('preserves an active Checkout promise of %s days without a trial-ledger reservation', async (duration) => {
    await claimCheckoutAttempt(db, {
      id: 'attempt_unlinked', clerkUserId: 'user_trial', runtimeSlot: 'primary',
      planSlug: 'matrix_starter', billingInterval: 'monthly', regionSlug: 'region_fsn1',
      serverType: 'cpx22', developerTools: ['codex'], trialPeriodDays: duration,
      createdAt: '2026-10-18T09:59:59.000Z',
    });
    expect((await checkout(app(), 'matrix_starter')).status).toBe(200);
    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(expect.objectContaining({ trialPeriodDays: duration }));
  });
});
