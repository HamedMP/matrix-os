import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createBillingRoutes, type StripeBillingClient } from '../../packages/platform/src/billing-routes.js';
import { createJourneyRoutes } from '../../packages/platform/src/journey-routes.js';
import { CustomerVpsError, logCustomerVpsError } from '../../packages/platform/src/customer-vps-errors.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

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
});
