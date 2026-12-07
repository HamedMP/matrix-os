import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBillingRoutes, type StripeBillingClient, type StripeWebhookEvent } from '../../packages/platform/src/billing-routes.js';
import { getBillingEntitlement, type PlatformDB } from '../../packages/platform/src/db.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

/**
 * Paid plan identity (ENG-520): a Stripe webhook that writes an owner's stored
 * entitlement schedules the Clerk/PostHog plan sync after its transaction
 * commits. Faults detected: a sync that runs inside the transaction (and so
 * could publish a plan that rolls back), a sync on a duplicate event that
 * wrote nothing, and a sync after a failed webhook.
 */

const env = {
  STRIPE_PRICE_MATRIX_BUILDER_MONTHLY: 'price_builder_monthly',
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
};

function subscriptionEvent(id: string): StripeWebhookEvent {
  return {
    id,
    type: 'customer.subscription.updated',
    created: 1_779_753_600,
    data: {
      object: {
        id: 'sub_123', customer: 'cus_123', status: 'active', current_period_end: 1_782_432_000,
        metadata: { clerk_user_id: 'user_123', matrix_region_slug: 'region_fsn1', matrix_runtime_slot: 'primary' },
        items: { data: [{
          price: { id: 'price_builder_monthly', unit_amount: 2000, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } },
          quantity: 1,
        }] },
      },
    },
  };
}

describe('paid plan sync after Stripe webhooks', () => {
  let db: PlatformDB;
  let stripe: StripeBillingClient;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    stripe = {
      apiTimeoutMs: 10_000,
      createCheckoutSession: vi.fn(), expireCheckoutSession: vi.fn(), retrieveCheckoutSession: vi.fn(),
      retrieveRecurringPrice: vi.fn(), createPortalSession: vi.fn(),
      constructWebhookEvent: vi.fn(() => subscriptionEvent('evt_plan_sync')),
    } as unknown as StripeBillingClient;
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
  });

  function deliver(schedule: (owner: string) => void) {
    const app = new Hono();
    app.route('/billing', createBillingRoutes({
      db, stripe, env, resolveClerkUserId: () => Promise.resolve(null), now: () => new Date('2026-05-30T00:00:00.000Z'),
      planSync: { schedule },
    }));
    return app.request('/billing/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'valid' }, body: '{}' });
  }

  it('syncs the committed paid plan once per owner, and not again for the duplicate event', async () => {
    const committed: Array<string | undefined> = [];
    const pending: Promise<void>[] = [];
    const schedule = vi.fn((owner: string) => {
      pending.push(getBillingEntitlement(db, owner).then((row) => { committed.push(row?.planSlug); }));
    });

    expect((await deliver(schedule)).status).toBe(200);
    await Promise.all(pending);
    expect(schedule).toHaveBeenCalledExactlyOnceWith('user_123');
    expect(committed).toEqual(['matrix_builder']);

    expect((await deliver(schedule)).status).toBe(200);
    expect(schedule).toHaveBeenCalledTimes(1);
  });

  it('does not sync when the webhook transaction fails', async () => {
    const schedule = vi.fn();
    const app = new Hono();
    app.route('/billing', createBillingRoutes({
      db, stripe, env, resolveClerkUserId: () => Promise.resolve(null), now: () => new Date('2026-05-30T00:00:00.000Z'),
      upsertEntitlement: async () => { throw new Error('write failed'); },
      planSync: { schedule },
    }));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await app.request('/billing/webhooks/stripe', { method: 'POST', headers: { 'stripe-signature': 'valid' }, body: '{}' });
    error.mockRestore();
    expect(response.status).toBe(500);
    expect(schedule).not.toHaveBeenCalled();
    expect(await getBillingEntitlement(db, 'user_123')).toBeUndefined();
  });
});
