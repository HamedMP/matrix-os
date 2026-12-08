import { Hono } from 'hono';
import { sql } from 'kysely';
import { expect, it, vi } from 'vitest';
import { registerGrowthRoutes } from '../../../packages/platform/src/growth/register.js';
import { destroyTestPlatformDb, growthDb, REGION } from './growth-test-db.js';

it('distinguishes an unknown region and recovers a failed default seed on the mounted route', async () => {
  const db = await growthDb();
  try {
    await db.executor.deleteFrom('growth_free_regions').execute();
    await sql`ALTER TABLE growth_free_regions ADD CONSTRAINT unavailable CHECK (cap < 0)`.execute(db.executor);
    const app = new Hono();
    const log = vi.fn();
    registerGrowthRoutes(app, { db, env: { MATRIX_FLAGS: 'all', MATRIX_FREE_TIER_MAX_RUNTIMES: '1', GROWTH_EMAIL_HMAC_SECRET: 'h'.repeat(48) },
      log, resolveUserId: async () => 'user_ava' });
    await vi.waitFor(() => expect(log).toHaveBeenCalled());
    const capacity = (query = '') => app.request('/api/growth/free-capacity' + query);
    expect((await capacity('?region=us-east')).status).toBe(404);
    expect((await capacity()).status).toBe(503);
    await sql`ALTER TABLE growth_free_regions DROP CONSTRAINT unavailable`.execute(db.executor);
    await vi.waitFor(async () => expect((await capacity()).status).toBe(200));
    expect(await (await capacity()).json()).toMatchObject({ region: { id: REGION.id } });
  } finally {
    await destroyTestPlatformDb(db);
  }
});
