import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from 'hono';
import { sql } from 'kysely';
import { FreeCapacitySchema, WaitlistEntrySchema } from '../../../packages/contracts/src/growth/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { loadGrowthConfig, type GrowthConfig } from '../../../packages/platform/src/growth/config.js';
import { createWaitlistRoutes, type WaitlistRouteDeps } from '../../../packages/platform/src/growth/waitlist-routes.js';
import type { GrowthGates } from '../../../packages/platform/src/growth/flags.js';
import { GrowthUnavailable } from '../../../packages/platform/src/growth/clerk-email.js';
import { admitFreeOwners, destroyTestPlatformDb, growthDb, REGION } from './growth-test-db.js';
import { createScopedPlatformDbs, freeTierPostgresUrl, type ScopedPlatformDbs } from '../free-tier-postgres-helper.js';
import { ensureFreeRegion } from '../../../packages/platform/src/growth/regions-repository.js';

/**
 * Waitlist routes through the real Hono app and the real repositories (spec
 * 2793 §8, R-WL-1..4). Faults detected: an unverified or signed-out owner
 * joining, oversized or invalid bodies reaching the database, provider or
 * validation detail leaking into a response, a plain email being stored, and
 * the gate being ignored when the kill switch is off.
 */
const T0 = new Date('2026-12-08T09:00:00.000Z');
const EMAIL = 'Ava.Lee+matrix@gmail.com';

function config(): GrowthConfig {
  const loaded = loadGrowthConfig({ PLATFORM_SECRET: 'x'.repeat(32), MATRIX_FREE_TIER_MAX_RUNTIMES: '2' });
  if (!loaded.ok) throw new Error('config');
  return loaded.config;
}

const gatesOn: GrowthGates = { umbrellaOn: true, enabled: async () => true };

describe('waitlist routes', () => {
  let db: PlatformDB;
  let deps: WaitlistRouteDeps;
  let email: string | null;
  let scoped: ScopedPlatformDbs | undefined;
  beforeEach(async ({ task }) => {
    if (freeTierPostgresUrl && task.name.startsWith('counts invited entries')) {
      scoped = await createScopedPlatformDbs('ws16_join_cap', 1);
      db = scoped.pools[0]!;
      await ensureFreeRegion(db, { ...REGION, cap: 2 });
    } else db = await growthDb(2);
    email = EMAIL;
    deps = {
      db, config: config(), gates: gatesOn, now: () => T0,
      resolveUserId: async (c: Context) => c.req.header('x-test-user') ?? null,
      emails: { read: async () => email },
      telemetry: { capture: vi.fn() },
    };
  });
  afterEach(async () => {
    app = undefined;
    if (scoped) await scoped.close();
    else await destroyTestPlatformDb(db);
    scoped = undefined;
  });

  let app: ReturnType<typeof createWaitlistRoutes> | undefined;
  function request(path: string, init: RequestInit & { user?: string | null } = {}) {
    const headers = new Headers(init.headers);
    if (init.user !== null) headers.set('x-test-user', init.user ?? 'user_ava');
    // One app per test, like production, so the per-owner limiter persists across requests.
    app ??= createWaitlistRoutes(deps);
    return app.request(path, { ...init, headers });
  }
  const joinBody = JSON.stringify({ region: REGION.id, useCase: 'coding' });
  const post = (body = joinBody, user?: string | null) => request('/api/growth/waitlist', {
    method: 'POST', body, headers: { 'content-type': 'application/json' }, ...(user === undefined ? {} : { user }),
  });

  it('refuses a signed-out owner with 401 and the gate-off case with 503 unavailable', async () => {
    expect((await post(joinBody, null)).status).toBe(401);
    deps.gates = { umbrellaOn: true, enabled: async () => false };
    const off = await post();
    expect(off.status).toBe(503);
    expect(await off.json()).toEqual({ code: 'unavailable', error: expect.any(String) });
  });

  it('answers 403 email_unverified for an owner without a verified primary email', async () => {
    email = null;
    const response = await post();
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe('email_unverified');
    expect(await db.executor.selectFrom('growth_waitlist_entries').selectAll().execute()).toHaveLength(0);
  });

  it('answers 503 unavailable when Clerk is down or unconfigured, never 404', async () => {
    deps.emails = { read: async () => { throw new GrowthUnavailable(); } };
    expect((await post()).status).toBe(503);
    delete deps.emails;
    expect((await post()).status).toBe(503);
  });

  it('joins, stores only an HMAC of the email, and returns the same entry on a repeat join', async () => {
    const first = await post();
    expect(first.status).toBe(201);
    const entry = WaitlistEntrySchema.parse(await first.json());
    expect(entry).toMatchObject({ status: 'waiting', position: 1, useCase: 'coding', eta: { kind: 'email' } });
    const again = await post();
    expect(again.status).toBe(200);
    expect((await again.json()).id).toBe(entry.id);
    const rows = await db.executor.selectFrom('growth_waitlist_entries').selectAll().execute();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/ava\.lee|gmail/i);
    expect(rows[0]!.email_hmac).toMatch(/^[a-f0-9]{64}$/);
    expect(deps.telemetry!.capture).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(deps.telemetry!.capture).mock.calls)).not.toMatch(/ava\.lee|gmail/i);
  });

  it('collides dot and +tag variants of one Gmail inbox to the same HMAC', async () => {
    await post();
    email = 'avalee@gmail.com';
    await post(joinBody, 'user_bob');
    const rows = await db.executor.selectFrom('growth_waitlist_entries').select('email_hmac').execute();
    expect(new Set(rows.map((row) => row.email_hmac)).size).toBe(1);
  });

  it('rejects an invalid region or use case with 400 and a generic body', async () => {
    for (const body of [
      JSON.stringify({ region: 'EU', useCase: 'coding' }),
      JSON.stringify({ region: REGION.id, useCase: 'most_recent' }),
      JSON.stringify({ region: REGION.id, useCase: 'coding', extra: 1 }),
      '{not json',
    ]) {
      const response = await post(body);
      expect(response.status).toBe(400);
      const json = await response.json();
      expect(json).toEqual({ code: 'invalid_request', error: expect.any(String) });
      expect(JSON.stringify(json)).not.toMatch(/issues|zod|expected/i);
    }
  });

  it('limits POST and DELETE bodies to 2 KiB', async () => {
    const big = JSON.stringify({ region: REGION.id, useCase: 'coding', pad: 'x'.repeat(4096) });
    expect((await post(big)).status).toBe(400);
    const del = await request(`/api/growth/waitlist/me?region=${REGION.id}`, { method: 'DELETE', body: 'x'.repeat(4096) });
    expect(del.status).toBe(400);
  });

  it('rate limits an owner beyond 10 requests a minute', async () => {
    const statuses: number[] = [];
    for (let index = 0; index < 11; index += 1) statuses.push((await request('/api/growth/waitlist/me')).status);
    expect(statuses.slice(0, 10).every((status) => status === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('reports an open region without the waitlist and a full one with the would-be position', async () => {
    const open = FreeCapacitySchema.parse(await (await request('/api/growth/free-capacity')).json());
    expect(open).toMatchObject({ state: 'open', accountEmail: null, eta: { kind: 'email' } });
    expect(open.wouldBePosition).toBeUndefined();
    await admitFreeOwners(db, 2, T0);
    await post(joinBody, 'user_first');
    const response = await request('/api/growth/free-capacity');
    expect(response.headers.get('cache-control')).toBe('no-store, private');
    expect(response.headers.get('cdn-cache-control')).toBe('no-store');
    const full = FreeCapacitySchema.parse(await response.json());
    expect(full).toMatchObject({ state: 'full', wouldBePosition: 2, accountEmail: EMAIL, region: REGION });
  });

  it('reports a closed region as closed', async () => {
    await db.executor.updateTable('growth_free_regions').set({ open: false }).where('region_id', '=', REGION.id).execute();
    const closed = FreeCapacitySchema.parse(await (await request('/api/growth/free-capacity')).json());
    expect(closed.state).toBe('closed');
  });

  it('counts invited entries toward the regional cap but not the queue position', async () => {
    await admitFreeOwners(db, 2, T0);
    await sql`INSERT INTO growth_waitlist_entries
      (id, region_id, clerk_user_id, email_hmac, use_case, status)
      SELECT gen_random_uuid(), ${REGION.id}, 'user_queued_' || n, repeat('a', 64), 'coding',
        CASE WHEN n = 1 THEN 'waiting' ELSE 'invited' END
      FROM generate_series(1, 9999) AS n`.execute(db.executor);
    const responses = scoped
      ? await Promise.all([post(joinBody, 'user_a'), post(joinBody, 'user_b')])
      : [await post(joinBody, 'user_a'), await post(joinBody, 'user_b')];
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(await responses.find((response) => response.status === 409)!.json()).toMatchObject({ code: 'waitlist_full' });
    const capacity = FreeCapacitySchema.parse(await (await request('/api/growth/free-capacity')).json());
    expect(capacity).toMatchObject({ waitlistFull: true, wouldBePosition: 3 });
  });

  it('lists my entries and leaves with 204, then 404 when nothing is left', async () => {
    await post();
    const mine = await (await request('/api/growth/waitlist/me')).json();
    expect(mine.entries).toHaveLength(1);
    expect((await request(`/api/growth/waitlist/me?region=${REGION.id}`, { method: 'DELETE' })).status).toBe(204);
    expect((await request(`/api/growth/waitlist/me?region=${REGION.id}`, { method: 'DELETE' })).status).toBe(404);
    expect((await (await request('/api/growth/waitlist/me')).json()).entries).toHaveLength(0);
  });
});
