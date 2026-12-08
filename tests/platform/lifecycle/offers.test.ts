import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { createBillingOffersRoutes } from '../../../packages/platform/src/lifecycle/offers-route.js';
import { featureGateOpen } from '../../../packages/platform/src/lifecycle/feature-gate.js';

// Spec 2792 LC-5. User outcome: the Free card on L4.1 swaps to WS-16's waitlist
// card when free capacity is full, and never shows an error. Faults caught: the
// route leaking a raw failure, answering while the flags are off, or trusting
// an unauthenticated caller.
const ON = { MATRIX_FLAGS: 'studio_v2,studio_v2_lifecycle' };
const AT = new Date('2026-12-08T01:00:00.000Z');

function app(deps: Partial<Parameters<typeof createBillingOffersRoutes>[0]> = {}) {
  const root = new Hono();
  root.route('/billing', createBillingOffersRoutes({
    env: ON,
    resolveClerkUserId: async () => 'user_free',
    now: () => AT,
    logError: () => undefined,
    ...deps,
  }));
  return root;
}

describe('GET /billing/offers', () => {
  it('reports open, full and closed from the free admission state', async () => {
    for (const state of ['open', 'full', 'closed'] as const) {
      const res = await app({ freeOfferState: async () => state }).request('/billing/offers');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ free: { state, region: 'eu' }, observedAt: AT.toISOString() });
    }
  });

  it('is unavailable, not an error, when there is no free provisioner or the read fails', async () => {
    const none = await app().request('/billing/offers');
    expect((await none.json()).free.state).toBe('unavailable');
    const failing = await app({ freeOfferState: async () => { throw new Error('connection terminated: secret host'); } })
      .request('/billing/offers');
    expect(failing.status).toBe(200);
    const text = await failing.text();
    expect(text).not.toContain('secret host');
    expect(JSON.parse(text).free.state).toBe('unavailable');
  });

  it('answers 503 unavailable while either flag is off', async () => {
    const freeOfferState = vi.fn(async () => 'open' as const);
    for (const flags of [undefined, '', 'studio_v2', 'studio_v2_lifecycle']) {
      const res = await app({ env: { MATRIX_FLAGS: flags }, freeOfferState }).request('/billing/offers');
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ code: 'unavailable' });
    }
    expect(freeOfferState).not.toHaveBeenCalled();
  });

  it('refuses a caller without a session', async () => {
    const freeOfferState = vi.fn(async () => 'open' as const);
    const res = await app({ resolveClerkUserId: async () => null, freeOfferState }).request('/billing/offers');
    expect(res.status).toBe(401);
    expect(freeOfferState).not.toHaveBeenCalled();
  });
});

describe('lifecycle gate stub (WS-2 MATRIX_FLAGS rules)', () => {
  it('needs the whole parent chain, accepts all, and honours -name', () => {
    expect(featureGateOpen({ MATRIX_FLAGS: ' studio_v2 , studio_v2_lifecycle ' })).toBe(true);
    expect(featureGateOpen({ MATRIX_FLAGS: 'studio_v2_lifecycle' })).toBe(false);
    expect(featureGateOpen({ MATRIX_FLAGS: 'all' })).toBe(true);
    expect(featureGateOpen({ MATRIX_FLAGS: 'all,-studio_v2' })).toBe(false);
    expect(featureGateOpen({ MATRIX_FLAGS: 'all,-plan_change' }, 'plan_change')).toBe(false);
    expect(featureGateOpen({ MATRIX_FLAGS: 'studio_v2,STUDIO V2 LIFECYCLE' })).toBe(false);
    expect(featureGateOpen({ MATRIX_FLAGS: `${'x,'.repeat(3000)}studio_v2,studio_v2_lifecycle` })).toBe(false);
  });
});
