import { describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import { createStripeBillingClient } from '../../packages/platform/src/stripe-billing.js';

/**
 * ENG-520 launch guard: the Stripe side of compensating one blocked Checkout
 * session that a free owner paid anyway. Faults detected: refunding anything
 * but that session's own invoice, reporting done while the invoice could still
 * be paid, creating a second refund instead of polling, a repeated cancel, and
 * an already refunded charge treated as a failure.
 */

type Invoice = { id: string; status: string; amount_paid: number; amount_due?: number; created?: number };

const FREE_SINCE = new Date('2026-11-27T12:00:00.000Z');
const AFTER_FREE = Math.floor(FREE_SINCE.getTime() / 1000) + 60;
const BEFORE_FREE = Math.floor(FREE_SINCE.getTime() / 1000) - 86_400;

function fakeStripe(options: {
  session?: Partial<{ status: string; subscription: string | null; invoice: string | null; payment_status: string; created: number }>;
  subscriptionStatus?: string;
  subscriptionCreated?: number;
  invoice?: Invoice;
  /** Every invoice on the subscription (Stripe lists newest first). */
  subscriptionInvoices?: Invoice[];
  refundError?: Error;
}) {
  const order: string[] = [];
  const calls = {
    order,
    cancel: vi.fn(async () => { order.push('cancel'); return {}; }),
    refundCreate: vi.fn(async () => {
      if (options.refundError) throw options.refundError;
      return { id: 're_new', status: 'pending' };
    }),
    refundRetrieve: vi.fn(async (id: string) => ({ id, status: 'succeeded' })),
    voidInvoice: vi.fn(async (id: string) => ({ id, status: 'void' })),
    invoiceRetrieve: vi.fn(async (id: string) => (id === options.invoice?.id
      ? options.invoice : options.subscriptionInvoices?.find((invoice) => invoice.id === id))),
    invoiceList: vi.fn(async () => {
      if (!options.subscriptionInvoices) throw new Error('other invoices must not be listed');
      return { data: options.subscriptionInvoices, has_more: false };
    }),
  };
  const stripe = {
    checkout: { sessions: { retrieve: vi.fn(async () => ({
      status: 'complete', subscription: 'sub_x', invoice: 'in_first', payment_status: 'paid', created: AFTER_FREE - 30, ...options.session,
    })) } },
    subscriptions: { retrieve: vi.fn(async () => ({
      status: options.subscriptionStatus ?? 'active', created: options.subscriptionCreated ?? AFTER_FREE,
    })), cancel: calls.cancel },
    invoices: { retrieve: calls.invoiceRetrieve, voidInvoice: calls.voidInvoice, list: calls.invoiceList },
    invoicePayments: { list: vi.fn(async ({ invoice }: { invoice: string }) => ({
      data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: `pi_${invoice}` } }],
    })) },
    refunds: { create: calls.refundCreate, retrieve: calls.refundRetrieve },
  } as unknown as Stripe;
  return { client: createStripeBillingClient({ secretKey: 'sk_test', stripe }), calls };
}

type CompensateInput = Parameters<NonNullable<ReturnType<typeof createStripeBillingClient>['compensateFreeOwnerCheckout']>>[0];

const compensate = (client: ReturnType<typeof fakeStripe>['client'], input: Partial<CompensateInput> = {}) =>
  client.compensateFreeOwnerCheckout!({
    sessionId: 'cs_x', refundId: null, refundRound: 0, completedAfter: null, linkSubscription: async () => undefined, ...input,
  });

describe('compensateFreeOwnerCheckout', () => {
  it('cancels once and refunds only the session\'s own paid invoice', async () => {
    const { client, calls } = fakeStripe({ invoice: { id: 'in_first', status: 'paid', amount_paid: 2000 } });
    expect(await compensate(client)).toEqual({ blocked: true, subscriptionId: 'sub_x', settled: false, refund: { id: 're_new', status: 'pending' } });
    expect(calls.cancel).toHaveBeenCalledWith('sub_x', { invoice_now: false, prorate: false },
      { idempotencyKey: 'matrix-free-owner-cancel:sub_x' });
    expect(calls.invoiceRetrieve).toHaveBeenCalledWith('in_first');
    expect(calls.invoiceList).not.toHaveBeenCalled();
    expect(calls.refundCreate).toHaveBeenCalledWith(expect.objectContaining({ payment_intent: 'pi_in_first' }),
      { idempotencyKey: 'matrix-free-owner-refund:pi_in_first' });
  });

  it('polls an existing refund instead of creating another', async () => {
    const { client, calls } = fakeStripe({ subscriptionStatus: 'canceled', invoice: { id: 'in_first', status: 'paid', amount_paid: 2000 } });
    expect(await compensate(client, { refundId: 're_1' })).toEqual({ blocked: true, subscriptionId: 'sub_x', settled: false, refund: { id: 're_1', status: 'succeeded' } });
    expect(calls.refundCreate).not.toHaveBeenCalled();
    expect(calls.cancel).not.toHaveBeenCalled();
  });

  it('starts a new refund round with a new idempotency key after a failed refund', async () => {
    const { client, calls } = fakeStripe({ invoice: { id: 'in_first', status: 'paid', amount_paid: 2000 } });
    await compensate(client, { refundRound: 2 });
    expect(calls.refundCreate).toHaveBeenCalledWith(expect.anything(), { idempotencyKey: 'matrix-free-owner-refund:pi_in_first:2' });
  });

  it('voids an open invoice, reports a draft as unsettled, and treats void, uncollectible and zero-charge as settled', async () => {
    const open = fakeStripe({ invoice: { id: 'in_first', status: 'open', amount_paid: 0 } });
    expect(await compensate(open.client)).toEqual({ blocked: true, subscriptionId: 'sub_x', settled: true, refund: null });
    expect(open.calls.voidInvoice).toHaveBeenCalledWith('in_first', {}, { idempotencyKey: 'matrix-free-owner-void:in_first' });
    expect((await compensate(fakeStripe({ invoice: { id: 'in_first', status: 'draft', amount_paid: 0 } }).client)).settled).toBe(false);
    for (const status of ['void', 'uncollectible']) {
      expect((await compensate(fakeStripe({ invoice: { id: 'in_first', status, amount_paid: 0 } }).client)).settled).toBe(true);
    }
    expect((await compensate(fakeStripe({
      invoice: { id: 'in_first', status: 'paid', amount_paid: 0 }, subscriptionInvoices: [{ id: 'in_first', status: 'paid', amount_paid: 0 }],
    }).client)).settled).toBe(true);
  });

  it('treats a session that never completed as nothing to refund once expired', async () => {
    const expired = fakeStripe({ session: { status: 'expired', subscription: null, invoice: null } });
    expect(await compensate(expired.client)).toEqual({ blocked: true, subscriptionId: null, settled: true, refund: null });
    expect(expired.calls.cancel).not.toHaveBeenCalled();
  });

  it('treats an already refunded charge as settled and fails on any other refund error', async () => {
    const refunded = Object.assign(new Error('already refunded'), { code: 'charge_already_refunded' });
    const done = fakeStripe({ invoice: { id: 'in_first', status: 'paid', amount_paid: 2000 }, refundError: refunded });
    expect(await compensate(done.client)).toEqual({ blocked: true, subscriptionId: 'sub_x', settled: true, refund: null });
    const failing = fakeStripe({ invoice: { id: 'in_first', status: 'paid', amount_paid: 2000 }, refundError: new Error('network') });
    await expect(compensate(failing.client)).rejects.toThrow('network');
  });

  describe('card trial conversion (review P1: a separate invoice when the trial converts)', () => {
    const trialInvoice: Invoice = { id: 'in_first', status: 'paid', amount_paid: 0, created: AFTER_FREE };

    it('refunds the first paid conversion invoice when the checkout invoice charged nothing', async () => {
      const { client, calls } = fakeStripe({
        invoice: trialInvoice,
        subscriptionInvoices: [
          { id: 'in_renewal', status: 'paid', amount_paid: 2000, created: AFTER_FREE + 60 * 86_400 },
          { id: 'in_conversion', status: 'paid', amount_paid: 2000, created: AFTER_FREE + 14 * 86_400 },
          trialInvoice,
        ],
      });
      expect(await compensate(client)).toEqual({ blocked: true, subscriptionId: 'sub_x', settled: false, refund: { id: 're_new', status: 'pending' } });
      expect(calls.invoiceList).toHaveBeenCalledWith(expect.objectContaining({ subscription: 'sub_x' }));
      expect(calls.refundCreate).toHaveBeenCalledTimes(1);
      expect(calls.refundCreate).toHaveBeenCalledWith(expect.objectContaining({ payment_intent: 'pi_in_conversion' }),
        { idempotencyKey: 'matrix-free-owner-refund:pi_in_conversion' });
    });

    it('settles a trial that never converted, voids an open conversion invoice, and waits on a draft one', async () => {
      expect(await compensate(fakeStripe({ invoice: trialInvoice, subscriptionInvoices: [trialInvoice] }).client))
        .toEqual({ blocked: true, subscriptionId: 'sub_x', settled: true, refund: null });
      const open = fakeStripe({ invoice: trialInvoice, subscriptionInvoices: [
        { id: 'in_conversion', status: 'open', amount_paid: 0, amount_due: 2000 }, trialInvoice,
      ] });
      expect((await compensate(open.client)).settled).toBe(true);
      expect(open.calls.voidInvoice).toHaveBeenCalledWith('in_conversion', {}, { idempotencyKey: 'matrix-free-owner-void:in_conversion' });
      const draft = fakeStripe({ invoice: trialInvoice, subscriptionInvoices: [
        { id: 'in_conversion', status: 'draft', amount_paid: 0, amount_due: 2000 }, trialInvoice,
      ] });
      expect((await compensate(draft.client)).settled).toBe(false);
      expect(draft.calls.refundCreate).not.toHaveBeenCalled();
    });
  });

  describe('subscription link before cancel (review P1: cancellation webhook before the link is saved)', () => {
    it('persists the subscription link before canceling, and does not cancel when the link fails', async () => {
      const { client, calls } = fakeStripe({ invoice: { id: 'in_first', status: 'paid', amount_paid: 2000 } });
      await compensate(client, { linkSubscription: async (id) => { calls.order.push(`link:${id}`); } });
      expect(calls.order).toEqual(['link:sub_x', 'cancel']);
      const failing = fakeStripe({ invoice: { id: 'in_first', status: 'paid', amount_paid: 2000 } });
      await expect(compensate(failing.client, { linkSubscription: async () => { throw new Error('db down'); } })).rejects.toThrow('db down');
      expect(failing.calls.cancel).not.toHaveBeenCalled();
      expect(failing.calls.refundCreate).not.toHaveBeenCalled();
    });
  });

  describe('verified completion time (review P1: links opened before free admission and paid after it)', () => {
    it('compensates a checkout opened before free admission whose subscription Stripe created after it', async () => {
      const { client, calls } = fakeStripe({
        session: { created: BEFORE_FREE }, subscriptionCreated: AFTER_FREE, invoice: { id: 'in_first', status: 'paid', amount_paid: 2000 },
      });
      expect((await compensate(client, { completedAfter: FREE_SINCE })).blocked).toBe(true);
      expect(calls.cancel).toHaveBeenCalled();
      expect(calls.refundCreate).toHaveBeenCalled();
    });

    it('treats a subscription created in the same whole second as free admission as blocked', async () => {
      const sameSecond = Math.floor(FREE_SINCE.getTime() / 1000);
      const { client, calls } = fakeStripe({
        session: { created: BEFORE_FREE }, subscriptionCreated: sameSecond, invoice: { id: 'in_first', status: 'paid', amount_paid: 2000 },
      });
      expect((await compensate(client, { completedAfter: new Date(FREE_SINCE.getTime() + 500) })).blocked).toBe(true);
      expect(calls.refundCreate).toHaveBeenCalled();
    });

    it('treats a subscription created one second before free admission as legitimate', async () => {
      const { client, calls } = fakeStripe({
        session: { created: BEFORE_FREE }, subscriptionCreated: Math.floor(FREE_SINCE.getTime() / 1000) - 1,
        invoice: { id: 'in_first', status: 'paid', amount_paid: 2000 },
      });
      expect((await compensate(client, { completedAfter: new Date(FREE_SINCE.getTime() + 500) })).blocked).toBe(false);
      expect(calls.cancel).not.toHaveBeenCalled();
    });

    it('never touches a legitimate purchase that Stripe shows completed before free admission', async () => {
      const link = vi.fn(async () => undefined);
      const { client, calls } = fakeStripe({
        session: { created: BEFORE_FREE }, subscriptionCreated: BEFORE_FREE + 120, invoice: { id: 'in_first', status: 'paid', amount_paid: 2000 },
      });
      expect(await compensate(client, { completedAfter: FREE_SINCE, linkSubscription: link }))
        .toEqual({ blocked: false, subscriptionId: 'sub_x', settled: true, refund: null });
      expect(link).not.toHaveBeenCalled();
      expect(calls.cancel).not.toHaveBeenCalled();
      expect(calls.refundCreate).not.toHaveBeenCalled();
      expect(calls.voidInvoice).not.toHaveBeenCalled();
    });
  });

  it('reports a disputed charge for an operator instead of retrying the refund forever', async () => {
    const disputed = Object.assign(new Error('disputed'), { code: 'charge_disputed' });
    const { client } = fakeStripe({ invoice: { id: 'in_first', status: 'paid', amount_paid: 2000 }, refundError: disputed });
    expect(await compensate(client)).toEqual({ blocked: true, subscriptionId: 'sub_x', settled: false, refund: null, disputed: true });
  });
});
