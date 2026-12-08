import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { registerGrowth } from '../../../packages/gateway/src/growth/register.js';

/** Growth on but storage missing or broken answers 503, never 404 (misconfiguration is not not-found). */
describe('registerGrowth storage failures', () => {
  it('answers 503 when the database is missing', async () => {
    const app = new Hono();
    const growth = await registerGrowth({ app, db: null, env: { MATRIX_FLAGS: 'all' }, log: () => {} });
    expect((await app.request('/api/growth/milestones')).status).toBe(503);
    await growth.close();
  });

  it('answers 503 without details when bootstrap fails', async () => {
    const app = new Hono();
    const failing = { schema: { createTable: () => { throw new Error('db down'); } } } as never;
    const growth = await registerGrowth({ app, db: failing, env: { MATRIX_FLAGS: 'all' }, log: () => {} });
    const response = await app.request('/api/growth/milestones');
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain('db down');
    await growth.close();
  });

  it('mounts nothing with the umbrella off', async () => {
    const app = new Hono();
    await registerGrowth({ app, db: null, env: { MATRIX_FLAGS: 'studio_v2' }, log: () => {} });
    expect((await app.request('/api/growth/milestones')).status).toBe(404);
  });
});
