import { Hono } from 'hono';
import { Kysely } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CelebrationResponseSchema, MilestoneListSchema } from '../../../packages/contracts/src/growth/index.js';
import { registerGrowth, type GatewayGrowth } from '../../../packages/gateway/src/growth/register.js';
import type { GrowthPlatformClient } from '../../../packages/gateway/src/growth/platform-client.js';
import { AUTH_CONTEXT_READY_CONTEXT_KEY, PLATFORM_USER_ID_CONTEXT_KEY } from '../../../packages/gateway/src/request-principal.js';
import { createTestPGlite } from '../../helpers/pglite-test-helper.js';

/**
 * Gateway growth routes through the real composition (spec 2793 §8, R-ACT-4).
 * Faults detected: growth mounted with the umbrella off, an unauthenticated
 * read, a celebration before the platform confirmed, and a celebration shown
 * again after acknowledgement (the "not after reload" journey step).
 */
describe('gateway growth routes', () => {
  let db: Kysely<any>;
  let growth: GatewayGrowth;
  let confirmed = false;
  const platform: GrowthPlatformClient = {
    async reportMilestone(report) {
      if (!confirmed) throw new Error('platform down');
      return { milestone: report.milestone, firstTime: true, activated: report.milestone === 'agent_task_completed', count: 1 };
    },
  };

  beforeEach(async () => {
    confirmed = false;
    db = new Kysely<any>({ dialect: (await createTestPGlite()).dialect });
  });
  afterEach(async () => { await growth?.close(); await db.destroy(); });

  async function app(env: NodeJS.ProcessEnv, user: string | null = 'user_ava') {
    const hono = new Hono();
    hono.use('*', async (c, next) => {
      c.set(AUTH_CONTEXT_READY_CONTEXT_KEY as never, true as never);
      if (user) c.set(PLATFORM_USER_ID_CONTEXT_KEY as never, user as never);
      await next();
    });
    growth = await registerGrowth({ app: hono, db, env, platform, log: () => {} });
    return hono;
  }

  it('mounts nothing with the umbrella off', async () => {
    const hono = await app({ MATRIX_FLAGS: 'studio_v2' });
    expect((await hono.request('/api/growth/celebration')).status).toBe(404);
    expect(growth.milestones).toBeUndefined();
  });

  it('reads the WS-2 feature gate port lazily: off answers 503 even with MATRIX_FLAGS on, on serves', async () => {
    let on = false;
    const hono = new Hono();
    hono.use('*', async (c, next) => {
      c.set(AUTH_CONTEXT_READY_CONTEXT_KEY as never, true as never);
      c.set(PLATFORM_USER_ID_CONTEXT_KEY as never, 'user_ava' as never);
      await next();
    });
    growth = await registerGrowth({ app: hono, db, env: { MATRIX_FLAGS: 'all' }, platform, log: () => {},
      featureGate: () => ({ isEnabled: async (flag: string) => flag === 'studio_v2_growth' && on }) });
    expect((await hono.request('/api/growth/celebration')).status).toBe(503);
    on = true;
    expect((await hono.request('/api/growth/celebration')).status).toBe(200);
  });

  it('answers 503, not 404, when growth is on but its database is missing or bootstrap fails', async () => {
    const missing = new Hono();
    growth = await registerGrowth({ app: missing, db: null, env: { MATRIX_FLAGS: 'all' }, platform, log: () => {} });
    expect((await missing.request('/api/growth/milestones')).status).toBe(503);
    const broken = new Hono();
    const failing = { schema: { createTable: () => { throw new Error('db down'); } } } as never;
    growth = await registerGrowth({ app: broken, db: failing, env: { MATRIX_FLAGS: 'all' }, platform, log: () => {} });
    const response = await broken.request('/api/growth/celebration');
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain('db down');
  });

  it('falls back to MATRIX_FLAGS only when no port is provided', async () => {
    const hono = new Hono();
    growth = await registerGrowth({ app: hono, db, env: { MATRIX_FLAGS: 'studio_v2' }, platform, log: () => {}, featureGate: () => null });
    expect((await hono.request('/api/growth/enabled')).status).toBe(503);
  });

  it('refuses a request without an owner principal outside local development', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MATRIX_AUTH_TOKEN', 'x'.repeat(32));
    try {
      const hono = await app({ MATRIX_FLAGS: 'all' }, null);
      expect((await hono.request('/api/growth/celebration')).status).toBe(401);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('celebrates only after the platform confirms, and only until acknowledged', async () => {
    const hono = await app({ MATRIX_FLAGS: 'all' });
    await growth.milestones!.enqueue({ milestone: 'agent_task_completed', runRef: 'main_tab-1-t1', harness: 'opencode',
      occurredAt: new Date().toISOString(), durationSeconds: 30 });
    await growth.milestones!.flush();
    expect(CelebrationResponseSchema.parse(await (await hono.request('/api/growth/celebration')).json())).toEqual({ celebration: null });
    expect(MilestoneListSchema.parse(await (await hono.request('/api/growth/milestones')).json()).pending).toBe(1);
    confirmed = true;
    await new Promise((resolve) => setTimeout(resolve, 10));
    await db.updateTable('growth_milestone_outbox').set({ next_at: new Date(0).toISOString() }).execute();
    await growth.milestones!.flush();
    const shown = CelebrationResponseSchema.parse(await (await hono.request('/api/growth/celebration')).json());
    expect(shown.celebration).toMatchObject({ activated: true, harness: 'opencode', durationSeconds: 30 });
    expect((await hono.request('/api/growth/celebration/ack', { method: 'POST', body: '{}' })).status).toBe(204);
    expect(CelebrationResponseSchema.parse(await (await hono.request('/api/growth/celebration')).json())).toEqual({ celebration: null });
  });
});
