import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BillingOffersSchema } from '@matrix-os/contracts/lifecycle';
import { createBillingRoutes, type PrebillingCheckoutCoordinator, type StripeBillingClient } from '../../../packages/platform/src/billing-routes.js';
import { getLatestCheckoutAttempt, type PlatformDB } from '../../../packages/platform/src/db.js';
import { createBillingOffersRoutes } from '../../../packages/platform/src/lifecycle/offers-route.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/**
 * Builder waitlist (spec 2792 LC-3, ENG-771; Hamed 2026-12-08). User outcome:
 * a Studio v2 Builder is sold only while Matrix bare metal can build it.
 * Faults detected: a checkout that reaches Stripe for a Builder nobody can
 * build, a metal plan sent through Hetzner prebilling, a failed capacity read
 * treated as room, and today's catalog asking metal at all.
 */

const STUDIO_V2 = { MATRIX_RUNTIME_CATALOG: 'studio-v2' };
const PRICES = {
  STRIPE_PRICE_MATRIX_STARTER_MONTHLY: 'price_starter_monthly',
  STRIPE_PRICE_MATRIX_BUILDER_MONTHLY: 'price_builder_monthly',
  STRIPE_PRICE_MATRIX_MAX_MONTHLY: 'price_max_monthly',
};
const AT = new Date('2026-12-08T12:00:00.000Z');

describe('GET /billing/offers: Builder availability', () => {
  const FLAGS = { MATRIX_FLAGS: 'studio_v2,studio_v2_lifecycle' };

  function offers(env: NodeJS.ProcessEnv, builderAvailability?: () => Promise<'available' | 'waitlist'>) {
    const root = new Hono();
    root.route('/billing', createBillingOffersRoutes({
      env: { ...FLAGS, ...env },
      resolveClerkUserId: async () => 'user_plans',
      now: () => AT,
      logError: () => undefined,
      ...(builderAvailability ? { builderAvailability } : {}),
    }));
    return root.request('/billing/offers');
  }

  it('says waitlist when no metal host fits a Builder and available when one does', async () => {
    const full = await offers(STUDIO_V2, async () => 'waitlist');
    expect(full.status).toBe(200);
    expect(BillingOffersSchema.parse(await full.json()).builder).toEqual({ availability: 'waitlist' });

    const room = await offers(STUDIO_V2, async () => 'available');
    expect(BillingOffersSchema.parse(await room.json()).builder).toEqual({ availability: 'available' });
  });

  it('is a waitlist, never an error, without metal or when the capacity read fails', async () => {
    expect((await (await offers(STUDIO_V2)).json()).builder).toEqual({ availability: 'waitlist' });

    const failing = await offers(STUDIO_V2, async () => { throw new Error('connect ECONNREFUSED 10.0.0.7:8443'); });
    expect(failing.status).toBe(200);
    const text = await failing.text();
    expect(text).not.toContain('10.0.0.7');
    expect(JSON.parse(text).builder).toEqual({ availability: 'waitlist' });
  });

  it("keeps today's catalog available without asking metal", async () => {
    const read = vi.fn(async () => 'waitlist' as const);

    const res = await offers({}, read);

    expect((await res.json()).builder).toEqual({ availability: 'available' });
    expect(read).not.toHaveBeenCalled();
  });
});

describe('POST /billing/checkout: Builder on metal', () => {
  let db: PlatformDB;
  let stripe: StripeBillingClient;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    stripe = {
      apiTimeoutMs: 10_000,
      createCheckoutSession: vi.fn().mockResolvedValue({ url: 'https://checkout.stripe.test/session', id: 'cs_test_session' }),
      expireCheckoutSession: vi.fn().mockRejectedValue(new Error('unexpected checkout expiry')),
      retrieveCheckoutSession: vi.fn().mockRejectedValue(new Error('unexpected checkout retrieval')),
      retrieveRecurringPrice: vi.fn().mockRejectedValue(new Error('unexpected price retrieval')),
      createPortalSession: vi.fn().mockResolvedValue({ url: 'https://billing.stripe.test/session' }),
      constructWebhookEvent: vi.fn(),
    };
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
  });

  function prebillingSpy() {
    const refuse = async () => { throw new Error('prebilling must not prepare a metal plan'); };
    return {
      createIntent: vi.fn(refuse), startPreparation: vi.fn(refuse), getPreparationStatus: vi.fn(refuse),
      retryPreparation: vi.fn(refuse), resumePreparation: vi.fn(refuse), reconcilePreparations: vi.fn(refuse),
      authorizeSubscription: vi.fn(refuse), expireCheckout: vi.fn(refuse),
    } as unknown as PrebillingCheckoutCoordinator & { createIntent: ReturnType<typeof vi.fn> };
  }

  function checkout(input: {
    env?: NodeJS.ProcessEnv;
    builderAvailability?: () => Promise<'available' | 'waitlist'>;
    prebilling?: PrebillingCheckoutCoordinator;
    planSlug?: string;
    runtimeSlot?: string;
    largePlans?: boolean;
  }) {
    const app = new Hono();
    app.route('/billing', createBillingRoutes({
      db, stripe, env: { ...PRICES, ...input.env },
      resolveClerkUserId: async () => 'user_buyer',
      now: () => AT,
      flags: {
        configured: true, evaluate: async () => input.largePlans ?? false, onFlagChange: () => () => undefined, shutdown: async () => undefined,
      } as never,
      ...(input.builderAvailability ? { builderAvailability: input.builderAvailability } : {}),
      ...(input.prebilling ? { prebilling: input.prebilling } : {}),
    }));
    return app.request('/billing/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        planSlug: input.planSlug ?? 'matrix_builder', interval: 'monthly', regionSlug: 'region_ash', runtimeSlot: input.runtimeSlot ?? 'primary',
      }),
    });
  }

  it('refuses a Builder with 409 builder_waitlist before Stripe when metal cannot fit it', async () => {
    const res = await checkout({ env: STUDIO_V2, builderAvailability: async () => 'waitlist' });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'builder_waitlist' });
    expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
    // Nothing was claimed: the owner can check out the moment there is room.
    expect(await getLatestCheckoutAttempt(db, 'user_buyer', 'primary')).toBeUndefined();
  });

  it('refuses when this deployment has no metal, or the capacity read fails', async () => {
    const none = await checkout({ env: STUDIO_V2 });
    expect(none.status).toBe(409);
    expect(await none.json()).toEqual({ error: 'builder_waitlist' });

    const failing = await checkout({ env: STUDIO_V2, builderAvailability: async () => { throw new Error('hostd unreachable'); } });
    expect(failing.status).toBe(409);
    expect(await failing.json()).toEqual({ error: 'builder_waitlist' });
    expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('sells a Builder when metal has room, with no Hetzner server prepared before payment', async () => {
    const prebilling = prebillingSpy();
    const res = await checkout({
      // The production settings under which a primary Hetzner computer must be prepared before billing.
      env: { ...STUDIO_V2, CUSTOMER_VPS_ENABLED: 'true', MATRIX_BILLING_PROVIDER: 'stripe' },
      builderAvailability: async () => 'available',
      prebilling,
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://checkout.stripe.test/session' });
    expect(stripe.createCheckoutSession).toHaveBeenCalledTimes(1);
    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(expect.not.objectContaining({ prebillingIntentId: expect.anything() }));
    expect(prebilling.createIntent).not.toHaveBeenCalled();
    expect(await getLatestCheckoutAttempt(db, 'user_buyer', 'primary')).toMatchObject({ serverType: 'metal', status: 'open' });
  });

  it('refuses any other plan on metal, which has no shape to build', async () => {
    const res = await checkout({
      env: STUDIO_V2, planSlug: 'matrix_max', runtimeSlot: 'studio', largePlans: true, builderAvailability: async () => 'available',
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'plan_unavailable' });
    expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
  });

  it("sells today's Hetzner Builder without asking metal", async () => {
    const read = vi.fn(async () => 'waitlist' as const);

    const res = await checkout({ builderAvailability: read, runtimeSlot: 'studio' });

    expect(res.status).toBe(200);
    expect(read).not.toHaveBeenCalled();
    expect(stripe.createCheckoutSession).toHaveBeenCalledTimes(1);
  });

  it('still sells Starter on Hetzner in the Studio v2 catalog while Builder is a waitlist', async () => {
    const read = vi.fn(async () => 'waitlist' as const);

    const res = await checkout({ env: STUDIO_V2, planSlug: 'matrix_starter', runtimeSlot: 'studio', builderAvailability: read });

    expect(res.status).toBe(200);
    expect(read).not.toHaveBeenCalled();
  });
});
