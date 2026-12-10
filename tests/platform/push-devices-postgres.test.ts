import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pushDevicesView, registerPushDeviceRoutes } from '../../packages/platform/src/push-devices/index.js';
import { createScopedPlatformDbs, type ScopedPlatformDbs } from './free-tier-postgres-helper.js';

// Spec 652 C1 on real PostgreSQL: two platform instances with their own pools
// share one database. The registration limit and the 16-device cap must hold
// for concurrent requests, which a single-session WASM database cannot show.

const NOW = new Date('2026-12-10T10:00:00.000Z');
const clerk = {
  verify: async (token: string) => (token.startsWith('session:')
    ? { authenticated: true, userId: token.slice('session:'.length) }
    : { authenticated: false }),
};

function expoToken(seed: string | number): string {
  return `ExponentPushToken[${String(seed).padStart(22, 'x')}]`;
}

function register(app: Hono, user: string, seed: string | number) {
  return app.request('/api/push/devices', {
    method: 'POST',
    headers: { authorization: `Bearer session:${user}`, 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'expo', token: expoToken(seed), identity: `identity-${seed}`, platform: 'ios', label: 'Phone' }),
  });
}

describe('platform push device registry on PostgreSQL (spec 652 C1)', () => {
  let scoped: ScopedPlatformDbs;
  let apps: Hono[];

  beforeAll(async () => {
    scoped = await createScopedPlatformDbs('push_devices', 2);
    apps = scoped.pools.map((pool) => {
      const app = new Hono();
      registerPushDeviceRoutes(app, { db: pushDevicesView(pool), clerk, now: () => NOW });
      return app;
    });
  }, 60_000);

  afterAll(async () => { await scoped?.close(); });

  beforeEach(async () => {
    await sql`TRUNCATE push_sends, push_devices, push_rate_windows`.execute(scoped.pools[0].kysely);
  });

  async function counts(user: string) {
    const result = await sql<{ total: number; active: number }>`SELECT count(*)::integer AS total,
      count(*) FILTER (WHERE disabled_at IS NULL)::integer AS active FROM push_devices WHERE clerk_user_id = ${user}`
      .execute(scoped.pools[1].kysely);
    return result.rows[0];
  }

  it('admits exactly 30 of 40 concurrent registrations for one owner across two instances', async () => {
    const statuses = await Promise.all(Array.from({ length: 40 }, (_, index) =>
      register(apps[index % 2], 'user_burst', index).then(response => response.status)));

    expect(statuses.filter(status => status === 200)).toHaveLength(30);
    expect(statuses.filter(status => status === 429)).toHaveLength(10);
    expect(await counts('user_burst')).toEqual({ total: 30, active: 16 });
  });

  it('never leaves more than 16 active devices when new phones register at once', async () => {
    const pool = scoped.pools[0].kysely;
    for (let index = 0; index < 16; index += 1) {
      await sql`INSERT INTO push_devices (id, clerk_user_id, kind, token, identity_hash, platform, label, created_at, last_seen_at)
        VALUES (${randomUUID()}, 'user_cap', 'expo', ${expoToken(`old-${index}`)}, ${'0'.repeat(64)}, 'ios', 'Phone',
          ${new Date(NOW.getTime() - (index + 1) * 60_000)}, ${new Date(NOW.getTime() - (index + 1) * 60_000)})`.execute(pool);
    }

    const statuses = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      register(apps[index % 2], 'user_cap', `new-${index}`).then(response => response.status)));

    expect(statuses).toEqual(Array(10).fill(200));
    expect(await counts('user_cap')).toEqual({ total: 26, active: 16 });
  });

  it('leaves a token with its new owner when that owner takes it during the old owner’s eviction', async () => {
    const pool = scoped.pools[0].kysely;
    for (let index = 0; index < 16; index += 1) {
      const seen = new Date(NOW.getTime() - (index + 1) * 60_000);
      await sql`INSERT INTO push_devices (id, clerk_user_id, kind, token, identity_hash, platform, label, created_at, last_seen_at)
        VALUES (${randomUUID()}, 'user_previous', 'expo', ${expoToken(index === 15 ? 'handed-over' : `kept-${index}`)},
          ${'0'.repeat(64)}, 'ios', 'Phone', ${seen}, ${seen})`.execute(pool);
    }

    // The previous owner's new phone evicts its least recently seen device, the
    // very token the next owner registers at the same moment.
    const statuses = await Promise.all([
      register(apps[0], 'user_previous', 'fresh').then(response => response.status),
      register(apps[1], 'user_next', 'handed-over').then(response => response.status),
    ]);

    expect(statuses).toEqual([200, 200]);
    const handedOver = await sql<{ clerk_user_id: string; disabled_at: Date | null }>`SELECT clerk_user_id, disabled_at
      FROM push_devices WHERE token = ${expoToken('handed-over')}`.execute(pool);
    expect(handedOver.rows).toEqual([{ clerk_user_id: 'user_next', disabled_at: null }]);
    expect((await counts('user_previous')).active).toBeLessThanOrEqual(16);
  });
});
