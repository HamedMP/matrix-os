import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import type { ServerFeatureFlags } from '../../../packages/platform/src/feature-flags/server-flags.js';
import { registerGrowthRoutes } from '../../../packages/platform/src/growth/register.js';
import { getFreeAiPolicy } from '../../../packages/platform/src/growth/free-ai-policy.js';
import { destroyTestPlatformDb, growthDb } from './growth-test-db.js';

/** Enabling growth-starter-campaigns after startup still sets up the starter policy. */
describe('registerGrowthRoutes starter policy seed', () => {
  let db: PlatformDB;
  beforeEach(async () => { db = await growthDb(); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  it('seeds when the switch turns on later, not while it is off', async () => {
    let on = false;
    const listeners: Array<() => void> = [];
    const flags: ServerFeatureFlags = {
      configured: true,
      evaluate: async () => on,
      onFlagChange: (_flag, listener) => { listeners.push(listener); return () => {}; },
      shutdown: async () => undefined,
    } as ServerFeatureFlags;
    registerGrowthRoutes(new Hono(), { db, env: { MATRIX_FLAGS: 'all', GROWTH_EMAIL_HMAC_SECRET: 'h'.repeat(48) }, resolveUserId: async () => null, flags, log: () => {} });
    await vi.waitFor(async () => expect(listeners.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await getFreeAiPolicy(db.executor)).starterCampaignId).toBeNull();
    on = true;
    for (const listener of listeners) listener();
    await vi.waitFor(async () => expect((await getFreeAiPolicy(db.executor)).starterCampaignId).not.toBeNull());
  });
});
