import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { createBillingOffersRoutes } from '../../../packages/platform/src/lifecycle/offers-route.js';
import { featureGateOpen } from '../../../packages/platform/src/lifecycle/feature-gate.js';
import type { ServerFeatureFlags } from '../../../packages/platform/src/feature-flags/server-flags.js';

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
      expect(await res.json()).toMatchObject({ free: { state, region: 'eu' }, catalog: 'current', observedAt: AT.toISOString() });
    }
  });

  // Codex review P1: the Free card promised six hours whatever the sleeper used.
  it('reports the idle threshold the sleeper uses, so the Free card copy matches it', async () => {
    const byDefault = await app({ freeOfferState: async () => 'open' }).request('/billing/offers');
    expect((await byDefault.json()).free.idleSleepMinutes).toBe(360);
    const explicit = await app({ env: { ...ON, MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES: '90' }, freeOfferState: async () => 'open' }).request('/billing/offers');
    expect((await explicit.json()).free.idleSleepMinutes).toBe(90);
  });

  it.each(['{broken', 'null', '{}', '{"profiles":[{"sku":"builder"}]}'])(
    'rejects invalid Studio v2 catalog configuration during route setup (%s)',
    (raw) => {
      expect(() => app({
        env: { ...ON, MATRIX_RUNTIME_CATALOG: 'studio-v2', MATRIX_RUNTIME_CATALOG_JSON: raw },
      })).toThrow(/MATRIX_RUNTIME_CATALOG_JSON.*studio-v2/);
    },
  );

  it('reports the catalog checkout sells, so plan cards never promise more memory', async () => {
    const v2 = await app({ env: { ...ON, MATRIX_RUNTIME_CATALOG: 'studio-v2' } }).request('/billing/offers');
    expect((await v2.json()).catalog).toBe('studio-v2');
    const override = await app({ env: {
      ...ON,
      MATRIX_RUNTIME_CATALOG: 'studio-v2',
      MATRIX_RUNTIME_CATALOG_JSON: JSON.stringify({ profiles: [{
        sku: 'starter', label: 'Starter', provider: 'hetzner', serverType: 'cpx22',
        vcpu: 2, memoryGb: 4, diskGb: 80, active: true,
      }] }),
    } }).request('/billing/offers');
    expect((await override.json()).catalog).toBe('current');
  });

  // Codex review P1: a custom catalog answered `current`, so cards showed memory checkout does not sell.
  it('reports the memory checkout sells per plan and region, including a custom catalog', async () => {
    const memory = async (env: NodeJS.ProcessEnv, planSlug: string, regionSlug: string) => {
      const body = await (await app({ env }).request('/billing/offers')).json() as { machines: { planSlug: string; regionSlug: string; memoryGb: number }[] };
      return body.machines.find((machine) => machine.planSlug === planSlug && machine.regionSlug === regionSlug)?.memoryGb;
    };
    expect(await memory(ON, 'matrix_builder', 'region_fsn1')).toBe(16);
    expect(await memory({ ...ON, MATRIX_RUNTIME_CATALOG: 'studio-v2' }, 'matrix_builder', 'region_fsn1')).toBe(32);
    const custom = {
      ...ON,
      MATRIX_RUNTIME_CATALOG: 'studio-v2',
      MATRIX_RUNTIME_CATALOG_JSON: JSON.stringify({ profiles: [
        { sku: 'builder', label: 'Builder', provider: 'hetzner', serverType: 'ccx23', vcpu: 4, memoryGb: 24, diskGb: 160, active: true },
        { sku: 'builder', label: 'Builder', provider: 'hetzner', serverType: 'ccx33', vcpu: 8, memoryGb: 48, diskGb: 240, regionSlug: 'region_ash', active: true },
        { sku: 'max', label: 'Max', provider: 'hetzner', serverType: 'ccx43', vcpu: 16, memoryGb: 64, diskGb: 360, active: false },
      ] }),
    };
    expect(await memory(custom, 'matrix_builder', 'region_fsn1')).toBe(24);
    expect(await memory(custom, 'matrix_builder', 'region_ash')).toBe(48);
    // Checkout sells no Starter or active Max shape from this catalog: nothing is promised for them.
    expect(await memory(custom, 'matrix_starter', 'region_fsn1')).toBeUndefined();
    expect(await memory(custom, 'matrix_max', 'region_fsn1')).toBeUndefined();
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

  it('reports the effective sleep policy to signed-in owners without opening rollout-gated offers', async () => {
    const freeOfferState = vi.fn(async () => 'open' as const);
    const view = '/billing/offers?view=free-sleep';
    for (const [env, platformOn, expected] of [[ON, true, 360], [ON, false, 60], [{}, true, 60]] as const) {
      const flags = {
        configured: true,
        evaluate: vi.fn(async (_flag: string, subject: { distinctId: string }) =>
          subject.distinctId === 'platform:studio-v2-lifecycle' && platformOn),
        onFlagChange: () => () => undefined,
        shutdown: async () => undefined,
      };
      const root = app({ env, flags, freeOfferState });
      expect((await root.request('/billing/offers')).status).toBe(503);
      const response = await root.request(view);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.free.idleSleepMinutes).toBe(expected);
      expect(body.free.state).toBe('unavailable');
      expect(body.machines).toBeUndefined();
    }
    expect(freeOfferState).not.toHaveBeenCalled();
    expect((await app({ env: {}, resolveClerkUserId: async () => null }).request(view)).status).toBe(401);
  });

  it('refuses a caller without a session', async () => {
    const freeOfferState = vi.fn(async () => 'open' as const);
    const res = await app({ resolveClerkUserId: async () => null, freeOfferState }).request('/billing/offers');
    expect(res.status).toBe(401);
    expect(freeOfferState).not.toHaveBeenCalled();
  });
});

describe('PostHog rollout switch', () => {
  function fakeFlags(value: boolean | undefined) {
    return { configured: true, evaluate: vi.fn(async () => value), onFlagChange: () => () => undefined, shutdown: async () => undefined };
  }
  it('answers 503 when PostHog has the switch off or unknown, even with the capability on', async () => {
    for (const value of [false, undefined]) {
      const flags = fakeFlags(value);
      const res = await app({ flags, freeOfferState: async () => 'open' }).request('/billing/offers');
      expect(res.status).toBe(503);
      expect(flags.evaluate).toHaveBeenCalledWith('studio-v2-lifecycle', { distinctId: 'user_free' });
    }
    expect((await app({ flags: fakeFlags(true), freeOfferState: async () => 'open' }).request('/billing/offers')).status).toBe(200);
  });

  it('reports the live platform threshold even when the owner remains in the rollout', async () => {
    let platformEnabled: boolean | undefined = true;
    const evaluate: ServerFeatureFlags['evaluate'] = async (_flag, subject) =>
      subject.distinctId === 'platform:studio-v2-lifecycle' ? platformEnabled : true;
    const root = app({ flags: { ...fakeFlags(true), evaluate } });
    for (const [enabled, minutes] of [[true, 360], [false, 60], [undefined, 60], [true, 360]] as const) {
      platformEnabled = enabled;
      const res = await root.request('/billing/offers');
      expect(res.status).toBe(200);
      expect((await res.json()).free.idleSleepMinutes).toBe(minutes);
    }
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
