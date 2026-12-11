import { describe, expect, it } from 'vitest';
import { createGrowthGates, parseDevFlagList } from '../../../packages/platform/src/growth/flags.js';
import { emailHmac, loadGrowthConfig, normalizeEmailForHmac } from '../../../packages/platform/src/growth/config.js';
import type { ServerFeatureFlags } from '../../../packages/platform/src/feature-flags/server-flags.js';

/**
 * WS-16 gates and config (spec 2793 §8–9). Faults detected: a growth feature on
 * without the Studio v2 umbrella, a kill switch that fails open when PostHog
 * does not know the flag, and the HMAC key equalling the platform secret.
 */
const UMBRELLA = { MATRIX_FLAGS: 'studio_v2, studio_v2_growth' };

function flags(value: boolean | undefined): ServerFeatureFlags {
  return { configured: true, evaluate: async () => value, onFlagChange: () => () => {}, shutdown: async () => {} };
}

describe('growth gates', () => {
  it('is off without both umbrella flags', async () => {
    expect(await createGrowthGates({ env: {} }).enabled('waitlist', 'user_a')).toBe(false);
    expect(await createGrowthGates({ env: { MATRIX_FLAGS: 'studio_v2' } }).enabled('waitlist', 'user_a')).toBe(false);
  });

  it('follows the umbrella when no PostHog key is configured (dev build)', async () => {
    const env = { ...UMBRELLA, NODE_ENV: 'development' };
    expect(await createGrowthGates({ env }).enabled('starterCampaigns', 'matrix-platform')).toBe(true);
    expect(await createGrowthGates({ env: { ...env, MATRIX_FLAGS: 'studio_v2' } })
      .enabled('starterCampaigns', 'matrix-platform')).toBe(false);
  });

  it('keeps unconfigured production growth flags closed even with both umbrella flags on', async () => {
    const env = { ...UMBRELLA, NODE_ENV: 'production' };
    const unconfigured = { ...flags(true), configured: false };
    expect(await createGrowthGates({ env }).enabled('starterCampaigns', 'matrix-platform')).toBe(false);
    expect(await createGrowthGates({ env, flags: unconfigured }).enabled('waitlist', 'user_a')).toBe(false);
    expect(await createGrowthGates({ env, flags: flags(true) }).enabled('starterCampaigns', 'matrix-platform')).toBe(true);
  });

  it('fails closed for an unknown kill switch and honours an explicit off', async () => {
    expect(await createGrowthGates({ env: UMBRELLA, flags: flags(undefined) }).enabled('waitlist', 'user_a')).toBe(false);
    expect(await createGrowthGates({ env: UMBRELLA, flags: flags(false) }).enabled('waitlist', 'user_a')).toBe(false);
    expect(await createGrowthGates({ env: UMBRELLA, flags: flags(true) }).enabled('waitlist', 'user_a')).toBe(true);
  });

  it('parses MATRIX_FLAGS like WS-2: all, -name to force off, unknown or malformed names ignored', async () => {
    expect(await createGrowthGates({ env: { MATRIX_FLAGS: 'all' } }).enabled('waitlist', 'user_a')).toBe(true);
    expect(await createGrowthGates({ env: { MATRIX_FLAGS: 'all,-studio_v2_growth' } }).enabled('waitlist', 'user_a')).toBe(false);
    expect(await createGrowthGates({ env: { MATRIX_FLAGS: 'all,-studio_v2' } }).enabled('waitlist', 'user_a')).toBe(false);
    expect([...parseDevFlagList('studio_v2,,bad flag!,x')]).toEqual([['studio_v2', true], ['x', true]]);
  });
});

describe('growth config', () => {
  it('needs a secret and derives a key that is not the secret itself', () => {
    expect(loadGrowthConfig({})).toEqual({ ok: false, invalid: ['GROWTH_EMAIL_HMAC_SECRET'] });
    const loaded = loadGrowthConfig({ PLATFORM_SECRET: 's'.repeat(32) });
    if (!loaded.ok) throw new Error('config');
    expect(loaded.config.emailHmacKey.toString('utf8')).not.toContain('s'.repeat(16));
    expect(loaded.config.defaultRegion).toEqual({ id: 'eu-de', label: 'Europe' });
  });

  it('reports invalid settings by name only', () => {
    const loaded = loadGrowthConfig({ PLATFORM_SECRET: 's'.repeat(32), GROWTH_DEFAULT_REGION: 'Europe!' });
    expect(loaded).toEqual({ ok: false, invalid: ['GROWTH_DEFAULT_REGION'] });
  });

  it('normalises Gmail dots and +tags, but keeps other providers’ dots', () => {
    expect(normalizeEmailForHmac(' A.va+x@GoogleMail.com ')).toBe('ava@gmail.com');
    expect(normalizeEmailForHmac('a.va+x@example.com')).toBe('a.va+x@example.com');
    expect(normalizeEmailForHmac('a.va+x@outlook.com')).toBe('a.va@outlook.com');
    const key = Buffer.alloc(32, 1);
    expect(emailHmac(key, 'a.va@gmail.com')).toBe(emailHmac(key, 'ava+1@gmail.com'));
  });
});
