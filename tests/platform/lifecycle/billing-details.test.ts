import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BillingDetailsSchema } from '@matrix-os/contracts/lifecycle';
import { upsertBillingCustomer, type PlatformDB } from '../../../packages/platform/src/db.js';
import { createBillingDetailsRoutes, invoiceLabel } from '../../../packages/platform/src/lifecycle/billing-details-route.js';
import type { StripeBillingClient } from '../../../packages/platform/src/billing/stripe-client.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

// Spec 2792 LC-9, Figma 3g.16 (3050:15183). User outcome: Billing shows the
// card on file and invoices 12 at a time, AI credit included. Faults caught:
// Stripe text or errors reaching the client, a non-https PDF link, more than
// 12 invoices on a page, another owner's customer read, flags off.
let db: PlatformDB;
beforeEach(async () => { ({ db } = await createTestPlatformDb()); });
afterEach(async () => { await destroyTestPlatformDb(db); });

function invoice(n: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `in_${n}`, created: 1_765_000_000 + n, amountPaid: 10_000, amountDue: 10_000, currency: 'USD', status: 'paid',
    description: null, firstLineDescription: '1 × Matrix Builder (at $100.00 / month)', pdfUrl: `https://pay.stripe.com/invoice/${n}/pdf`, ...overrides,
  };
}

function app(stripe: Partial<StripeBillingClient>, env: NodeJS.ProcessEnv = { MATRIX_FLAGS: 'all' }, owner = 'user_paid') {
  const root = new Hono();
  root.route('/billing', createBillingDetailsRoutes({ db, stripe: stripe as StripeBillingClient, env, resolveClerkUserId: async () => owner }));
  return root;
}

describe('GET /billing/details', () => {
  it('returns the card and 12 invoices with a cursor, labelled from known plan words only', async () => {
    await upsertBillingCustomer(db, { clerkUserId: 'user_paid', stripeCustomerId: 'cus_123', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' });
    const listBillingDetails = vi.fn(async () => ({
      paymentMethod: { brand: 'visa', last4: '4242', expMonth: 8, expYear: 2028 },
      invoices: [invoice(1, { firstLineDescription: 'Matrix AI credit $5' }), ...Array.from({ length: 12 }, (_, n) => invoice(n + 2))],
      hasMore: true,
    }));
    const res = await app({ listBillingDetails }).request('/billing/details');
    expect(res.status).toBe(200);
    const body = BillingDetailsSchema.parse(await res.json());
    expect(body.paymentMethod).toEqual({ brand: 'visa', last4: '4242', expMonth: 8, expYear: 2028 });
    expect(body.invoices).toHaveLength(12);
    expect(body.invoices[0]).toMatchObject({ description: 'AI credit', amountMinor: 10_000, currency: 'usd', status: 'paid' });
    expect(body.nextCursor).toBe('in_12');
    expect(listBillingDetails).toHaveBeenCalledWith({ customerId: 'cus_123', limit: 12 });
    await app({ listBillingDetails }).request('/billing/details?cursor=in_12');
    expect(listBillingDetails).toHaveBeenLastCalledWith({ customerId: 'cus_123', limit: 12, startingAfter: 'in_12' });
  });

  it('drops non-https PDF links and unknown statuses', async () => {
    await upsertBillingCustomer(db, { clerkUserId: 'user_paid', stripeCustomerId: 'cus_123', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' });
    const res = await app({ listBillingDetails: async () => ({ paymentMethod: null, invoices: [invoice(1, { pdfUrl: 'http://x/pdf', status: 'weird' })], hasMore: false }) }).request('/billing/details');
    const body = BillingDetailsSchema.parse(await res.json());
    expect(body.invoices[0]).toMatchObject({ pdfUrl: null, status: 'open' });
    expect(body.nextCursor).toBeNull();
  });

  it('answers an empty page for an owner with no Stripe customer, and 503 with no detail on a Stripe failure', async () => {
    expect(await (await app({ listBillingDetails: vi.fn() }, undefined, 'user_free').request('/billing/details')).json())
      .toEqual({ renewsAt: null, paymentMethod: null, invoices: [], nextCursor: null });
    await upsertBillingCustomer(db, { clerkUserId: 'user_paid', stripeCustomerId: 'cus_123', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await app({ listBillingDetails: async () => { throw new Error('No such customer: cus_123 (sk_live_x)'); } }).request('/billing/details');
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain('cus_123');
    vi.restoreAllMocks();
  });

  it('is gated and validates the cursor', async () => {
    expect((await app({}, {}).request('/billing/details')).status).toBe(503);
    expect((await app({}).request('/billing/details?cursor=../../x')).status).toBe(400);
  });

  it('labels invoices only with known words', () => {
    expect(invoiceLabel('1 × Matrix Max')).toBe('Max');
    expect(invoiceLabel('Some <script> thing')).toBe('Matrix');
    expect(invoiceLabel(null)).toBe('Matrix');
  });
});
