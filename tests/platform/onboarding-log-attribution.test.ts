import { Hono } from 'hono';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createBillingRoutes, type StripeBillingClient } from '../../packages/platform/src/billing-routes.js';
import { createJourneyRoutes } from '../../packages/platform/src/journey-routes.js';
import { CustomerVpsError, logCustomerVpsError } from '../../packages/platform/src/customer-vps-errors.js';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { backfillFirstRunRecords, loadJourney } from '../../packages/platform/src/journey.js';
import { runCustomerVpsReconciliationPass } from '../../packages/platform/src/customer-vps-reconciliation-worker.js';
import type { CustomerVpsService } from '../../packages/platform/src/customer-vps-types.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';
import {
  createTestPlatformDb as createPGliteDb,
  destroyTestPlatformDb as destroyPGliteDb,
} from './platform-db-test-helper.js';

// The Guardian sink keeps lines with jsonPayload.clerkUserId, so every
// onboarding failure must name its user and never carry raw provider text.
const RAW = 'provider said sk_live_leak for owner@example.com at /srv/secret';

const env = {
  STRIPE_PRICE_MATRIX_STARTER_MONTHLY: 'price_starter_monthly',
  STRIPE_PRICE_MATRIX_STARTER_ANNUAL: 'price_starter_annual',
  STRIPE_PRICE_MATRIX_BUILDER_MONTHLY: 'price_builder_monthly',
  STRIPE_PRICE_MATRIX_BUILDER_ANNUAL: 'price_builder_annual',
  STRIPE_PRICE_MATRIX_MAX_MONTHLY: 'price_max_monthly',
  STRIPE_PRICE_MATRIX_MAX_ANNUAL: 'price_max_annual',
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
};

let db: PlatformDB;
let writeSpy: MockInstance<typeof process.stdout.write>;

function jsonLines(): Array<Record<string, unknown>> {
  return writeSpy.mock.calls
    .map(([chunk]) => String(chunk))
    .filter((text) => text.startsWith('{'))
    .map((text) => JSON.parse(text) as Record<string, unknown>);
}

function only(event: string): Record<string, unknown> {
  const matches = jsonLines().filter((line) => line.event === event);
  expect(matches).toHaveLength(1);
  return matches[0];
}

function expectNoRawText(): void {
  for (const [chunk] of writeSpy.mock.calls) {
    expect(String(chunk)).not.toContain('sk_live_leak');
    expect(String(chunk)).not.toContain('owner@example.com');
  }
}

beforeEach(async () => {
  ({ db } = await createTestPlatformDb());
  writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await destroyTestPlatformDb(db);
});

function stripeClient(): StripeBillingClient {
  return {
    apiTimeoutMs: 10_000,
    createCheckoutSession: vi.fn().mockRejectedValue(new Error(RAW)),
    expireCheckoutSession: vi.fn().mockRejectedValue(new Error('unexpected')),
    retrieveCheckoutSession: vi.fn().mockRejectedValue(new Error('unexpected')),
    retrieveRecurringPrice: vi.fn().mockRejectedValue(new Error('unexpected')),
    createPortalSession: vi.fn().mockRejectedValue(new Error('unexpected')),
    constructWebhookEvent: vi.fn(),
  };
}

describe('onboarding log attribution', () => {
  it('a failing checkout.session.completed webhook logs ERROR with the owner and no raw text', async () => {
    const stripe = stripeClient();
    vi.mocked(stripe.constructWebhookEvent).mockReturnValue({
      id: 'evt_fail', type: 'checkout.session.completed', created: 1_779_753_600,
      data: {
        object: {
          id: 'cs_fail', mode: 'payment', client_reference_id: 'user_123', amount_total: 10000, currency: 'usd',
          metadata: { clerk_user_id: 'user_123', matrix_attr_rdt_cid: 'reddit-click' },
        },
      },
    });
    const app = new Hono();
    app.route('/billing', createBillingRoutes({
      db, stripe, env, resolveClerkUserId: () => Promise.resolve(null),
      now: () => new Date('2026-05-30T00:00:00.000Z'),
      redditConversions: { sendPurchase: vi.fn().mockRejectedValue(new Error(RAW)), sendSignUp: vi.fn() },
    }));

    const res = await app.request('/billing/webhooks/stripe', {
      method: 'POST', headers: { 'stripe-signature': 'valid' }, body: '{}',
    });

    expect(res.status).toBe(500);
    const line = only('billing.stripe_webhook_processing_failed');
    expect(line).toMatchObject({ severity: 'ERROR', clerkUserId: 'user_123', stripeEventType: 'checkout.session.completed' });
    expect(line).not.toHaveProperty('errorMessage');
    expectNoRawText();
  });

  it('a failing invoice webhook without Clerk metadata logs the owner already stored for its subscription', async () => {
    const stripe = stripeClient();
    const at = (iso: string) => Date.parse(iso) / 1000;
    vi.mocked(stripe.constructWebhookEvent)
      .mockReturnValueOnce({
        id: 'evt_trial', type: 'customer.subscription.updated', created: at('2026-05-23T00:00:00.000Z'),
        data: {
          object: {
            id: 'sub_trial', customer: 'cus_123', status: 'trialing', current_period_end: at('2026-05-30T00:00:00.000Z'),
            trial_start: at('2026-05-23T00:00:00.000Z'), trial_end: at('2026-05-30T00:00:00.000Z'),
            metadata: { clerk_user_id: 'user_123', matrix_region_slug: 'region_fsn1', matrix_runtime_slot: 'primary' },
            items: {
              data: [{
                price: { id: 'price_builder_monthly', unit_amount: 20000, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } },
                quantity: 1,
              }],
            },
          },
        },
      })
      .mockReturnValueOnce({
        id: 'evt_invoice_fail', type: 'invoice.payment_failed', created: at('2026-05-30T00:00:00.000Z'),
        data: {
          object: {
            id: 'in_fail', created: at('2026-05-30T00:00:00.000Z'), billing_reason: 'subscription_cycle',
            amount_due: 0, amount_paid: 0, currency: 'usd',
            parent: { subscription_details: { subscription: 'sub_trial' } },
          },
        },
      });
    const app = new Hono();
    app.route('/billing', createBillingRoutes({
      db, stripe, env, resolveClerkUserId: () => Promise.resolve(null),
      now: () => new Date('2026-05-30T00:00:00.000Z'),
    }));
    const post = () => app.request('/billing/webhooks/stripe', {
      method: 'POST', headers: { 'stripe-signature': 'valid' }, body: '{}',
    });

    expect((await post()).status).toBe(200);
    // Break the write after the stored-owner lookup, so only the database knows the owner.
    await sql`DROP TABLE billing_runtime_actions CASCADE`.execute(db.executor);
    expect((await post()).status).toBe(500);

    const line = only('billing.stripe_webhook_processing_failed');
    expect(line).toMatchObject({ severity: 'ERROR', clerkUserId: 'user_123', stripeEventType: 'invoice.payment_failed' });
  });

  it('a checkout creation failure logs the owner without the provider message', async () => {
    const app = new Hono();
    app.route('/billing', createBillingRoutes({
      db, stripe: stripeClient(), env, resolveClerkUserId: () => Promise.resolve('user_123'),
      now: () => new Date('2026-05-30T00:00:00.000Z'),
    }));

    const res = await app.request('/billing/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ planSlug: 'matrix_builder', interval: 'monthly', regionSlug: 'region_nbg1', serverType: 'cpx42' }),
    });

    expect(res.status).toBe(503);
    const line = only('billing.checkout_creation_failed');
    expect(line).toMatchObject({ severity: 'ERROR', clerkUserId: 'user_123', errorName: 'Error' });
    expect(line).not.toHaveProperty('errorMessage');
    expectNoRawText();
  });

  it('a provisioning retry failure logs the owner and the enumerated failure code', async () => {
    const app = createJourneyRoutes({
      db,
      resolveUserId: async () => 'user_123',
      provisionRuntime: async () => { throw new CustomerVpsError(500, 'provider_unavailable', RAW); },
      verifyInternalToken: () => false,
      resolveHandleOwner: async () => null,
      appOrigin: 'https://app.matrix-os.com',
      maxProvisionAttempts: 3,
      now: () => new Date('2026-06-11T12:00:00.000Z'),
    });

    const res = await app.request('/api/journey/retry-provision', { method: 'POST' });

    expect(res.status).toBe(503);
    const line = only('journey.retry_provision_failed');
    expect(line).toMatchObject({ severity: 'ERROR', clerkUserId: 'user_123', errorCode: 'provider_unavailable' });
    expect(line).not.toHaveProperty('errorMessage');
    expectNoRawText();
  });

  it('customer VPS provisioning errors carry the owner on the structured line only', () => {
    logCustomerVpsError('provisioning job failed machineId=m-1', new CustomerVpsError(500, 'provider_timeout', RAW), {
      clerkUserId: 'user_123', handle: 'alice', machineId: 'm-1',
    });

    const line = only('customer_vps.error');
    expect(line).toMatchObject({
      severity: 'ERROR', clerkUserId: 'user_123', handle: 'alice', machineId: 'm-1', errorCode: 'provider_timeout',
    });
    expectNoRawText();
    // Operators still get the raw text, on a plain line the sink never matches.
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('sk_live_leak'));
  });

  it('overlapping journey reads record and log one phase change', async () => {
    // The real driver runs the reads in parallel; the WASM fallback shares one SQL
    // session, so it models the overlap with transactions serialized like a size-one pool.
    const real = process.env.MATRIX_PLATFORM_FIXTURE_POSTGRES_URL !== undefined;
    const raceDb = real ? db : (await createPGliteDb({ serializeTransactions: true })).db;
    try {
      const deps = { db: raceDb, now: () => new Date('2026-06-11T12:00:00.000Z'), maxProvisionAttempts: 3, appOrigin: 'https://app.matrix-os.com' };
      await Promise.all(Array.from({ length: 6 }, () => loadJourney('user_race', deps)));

      expect(jsonLines().filter((line) => line.event === 'journey.phase')).toHaveLength(1);
      const events = await raceDb.executor.selectFrom('onboarding_journey_events').select('to_phase')
        .where('clerk_user_id', '=', 'user_race').execute();
      expect(events).toEqual([{ to_phase: 'plan_required' }]);
    } finally {
      if (!real) await destroyPGliteDb(raceDb);
    }
  });

  it('a retryable first-run backfill probe failure logs INFO, so it cannot open a Guardian case', async () => {
    await insertUserMachine(db, {
      machineId: 'm-flaky', clerkUserId: 'user_flaky', handle: 'flaky', status: 'running', hetznerServerId: 1,
      publicIPv4: '203.0.113.9', provisionedAt: '2026-06-11T10:00:00.000Z',
    });
    await backfillFirstRunRecords(db, { probe: async () => { throw new Error(RAW); } });

    expect(only('journey.first_run_backfill_probe_failed')).toMatchObject({ severity: 'INFO', clerkUserId: 'user_flaky' });
    expectNoRawText();
  });

  it('an unreadable first-run backfill response logs INFO, so it cannot open a Guardian case', async () => {
    await insertUserMachine(db, {
      machineId: 'm-garbled', clerkUserId: 'user_garbled', handle: 'garbled', status: 'running', hetznerServerId: 2,
      publicIPv4: '203.0.113.10', provisionedAt: '2026-06-11T10:00:00.000Z',
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 200 })));
    try {
      await runCustomerVpsReconciliationPass({
        db,
        customerVpsService: { reconcileProvisioning: async () => ({ checked: 0, running: 0, failed: 0 }) } as unknown as CustomerVpsService,
        platformSecret: 'platform-secret-for-backfill-tests-0123',
        getBillingRuntimeCaptureEvent: () => undefined,
      });
    } finally { vi.unstubAllGlobals(); }

    expect(only('journey.first_run_backfill_parse_failed')).toMatchObject({ severity: 'INFO', clerkUserId: 'user_garbled' });
  });
});
