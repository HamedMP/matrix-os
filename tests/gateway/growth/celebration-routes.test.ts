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
    async listOwnerMilestones() { return []; },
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

  async function app(env: NodeJS.ProcessEnv, user: string | null = 'user_ava', ownerIds: readonly string[] = ['user_ava']) {
    const hono = new Hono();
    hono.use('*', async (c, next) => {
      c.set(AUTH_CONTEXT_READY_CONTEXT_KEY as never, true as never);
      if (user) c.set(PLATFORM_USER_ID_CONTEXT_KEY as never, user as never);
      await next();
    });
    growth = await registerGrowth({ app: hono, db, env, platform, ownerIds, log: () => {} });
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
    growth = await registerGrowth({ app: hono, db, env: { MATRIX_FLAGS: 'all' }, platform, ownerIds: ['user_ava'], log: () => {},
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

  it('answers 403 with no data to an authenticated principal who is not this computer\'s owner, on every growth route', async () => {
    const hono = new Hono();
    hono.use('*', async (c, next) => {
      c.set(AUTH_CONTEXT_READY_CONTEXT_KEY as never, true as never);
      c.set(PLATFORM_USER_ID_CONTEXT_KEY as never, 'user_collaborator' as never);
      await next();
    });
    const creditState = vi.fn(async () => ({ promotionalRemainingMicrousd: 1, addonRemainingMicrousd: 0 }) as never);
    const revokeRunShare = vi.fn(async () => true);
    const run = vi.fn(async () => ({ ref: { workspaceId: 'main', tabId: 't1' } }));
    growth = await registerGrowth({ app: hono, db, env: { MATRIX_FLAGS: 'all' }, ownerIds: ['user_ava'], log: () => {},
      platform: { ...platform, creditState, revokeRunShare },
      terminals: { events: { subscribe: () => ({ touch() {}, close() {}, markSeen: () => false }) }, status: {},
        inputActivity: { lastInputAt: () => undefined }, agents: { run } } as never });
    confirmed = true;
    await growth.milestones!.enqueue({ milestone: 'agent_task_completed', runRef: 'main_tab-1-t1', harness: 'opencode',
      occurredAt: new Date().toISOString(), durationSeconds: 30 }, { workspaceId: 'main', tabId: 'tab-1' });
    await growth.milestones!.flush();
    const json = { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } };
    const calls: Array<[string, RequestInit?]> = [
      ['/api/growth/milestones'], ['/api/growth/celebration'], ['/api/growth/celebration/ack', json],
      ['/api/growth/enabled'], ['/api/growth/credit-state'], ['/api/growth/first-run'],
      ['/api/growth/first-run/dismiss', json], ['/api/growth/first-run/reopen', json],
      ['/api/growth/first-run/start', { ...json, body: JSON.stringify({ harness: 'opencode' }) }],
      ['/api/agent-runs/main_tab-1-t1/share', json],
      ['/api/agent-runs/main_tab-1-t1/share/publish', { ...json, body: JSON.stringify({ removeSteps: [], showName: false }) }],
      ['/api/run-shares/opencode-finished-a-task-Ab3dE6gH9k', { method: 'DELETE' }],
    ];
    for (const [path, init] of calls) {
      const response = await hono.request(path, init);
      expect([path, response.status]).toEqual([path, 403]);
      expect(await response.json()).toEqual({ error: expect.any(String), code: 'forbidden' });
    }
    expect(creditState).not.toHaveBeenCalled();
    expect(revokeRunShare).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    // The ack was refused: the owner's celebration is still pending.
    expect((await growth.milestones!.pendingCelebration())).not.toBeNull();
  });

  it('fails closed when no owner is configured, except for the unauthenticated local-development principal', async () => {
    const hono = await app({ MATRIX_FLAGS: 'all' }, 'user_ava', []);
    expect((await hono.request('/api/growth/milestones')).status).toBe(403);
    await growth.close();
    const local = await app({ MATRIX_FLAGS: 'all' }, null, []);
    expect((await local.request('/api/growth/milestones')).status).toBe(200);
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
