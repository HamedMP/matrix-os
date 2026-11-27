import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { registerAppActivityRoutes } from '../../packages/platform/src/app-activity/routes.js';
import { eraseOwnerPlatformData } from '../../packages/platform/src/account-deletion/cleanup-data.js';
import { buildPlatformVerificationToken } from '../../packages/platform/src/platform-token.js';
import { buildPlatformUserProof } from '../../packages/platform/src/session-routing-websocket.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

const platformSecret = 'app-activity-route-secret-with-enough-length';
const now = new Date('2026-11-27T12:00:00.000Z');
const owners = {
  alice: { ownerId: 'user_alice', machineId: 'alice-machine', handle: 'alice' },
  bob: { ownerId: 'user_bob', machineId: 'bob-machine', handle: 'bob' },
};
let db: PlatformDB;
let app: Hono;

const get = (handle: string, path: string, headers: Record<string, string> = {}) => app.request(
  `/internal/containers/${handle}/app-activity/${path}`,
  { headers: { authorization: `Bearer ${buildPlatformVerificationToken(handle, platformSecret)}`, ...headers } });

async function seedActivity(owner: typeof owners.alice, opens: number) {
  const appRef = `vps:${owner.machineId}/tasks`;
  await db.executor.insertInto('app_share_activity_daily').values([
    { owner_id: owner.ownerId, app_ref: appRef, day: '2026-11-27', source: 'org', opens },
    { owner_id: owner.ownerId, app_ref: appRef, day: '2026-11-25', source: 'public', opens: opens * 10, unique_visitors: opens },
    { owner_id: owner.ownerId, app_ref: appRef, day: '2026-10-01', source: 'public', opens: 999 },
  ]).execute();
  await db.executor.insertInto('app_share_referrer_daily').values(Array.from({ length: 12 }, (_, index) => ({
    owner_id: owner.ownerId, app_ref: appRef, day: '2026-11-26', referrer_host: `${owner.handle}-${index}.example`, views: index + 1,
  }))).execute();
}

beforeAll(async () => {
  db = (await createTestPlatformDb()).db;
  for (const owner of Object.values(owners)) {
    await insertUserMachine(db, { machineId: owner.machineId, clerkUserId: owner.ownerId, handle: owner.handle,
      status: 'running', provisionedAt: now.toISOString() });
  }
  await seedActivity(owners.alice, 3);
  await seedActivity(owners.bob, 5);
  for (const [clerkId, name] of [['user_member_one', 'Member One'], ['user_member_two', 'Member Two']]) {
    await sql`INSERT INTO users (id, clerk_id, handle, display_name, email, container_id, plan, status, created_at, updated_at)
      VALUES (${randomUUID()}, ${clerkId}, ${clerkId.replaceAll('_', '-')}, ${name}, ${`${clerkId}@example.com`}, ${`container-${clerkId}`}, 'free', 'active', now(), now())`
      .execute(db.kysely);
  }
  await db.executor.insertInto('app_share_viewer_stats').values([
    { owner_id: owners.alice.ownerId, app_ref: 'vps:alice-machine/tasks', source: 'org', viewer_id: 'user_member_one',
      organization_id: 'org_team', opens: 2, first_at: new Date('2026-11-20T00:00:00Z'), last_at: new Date('2026-11-27T09:00:00Z') },
    { owner_id: owners.alice.ownerId, app_ref: 'vps:alice-machine/tasks', source: 'org', viewer_id: 'user_member_two',
      organization_id: 'org_team', opens: 1, first_at: new Date('2026-10-01T00:00:00Z'), last_at: new Date('2026-10-02T00:00:00Z') },
    { owner_id: owners.bob.ownerId, app_ref: 'vps:bob-machine/tasks', source: 'org', viewer_id: 'user_member_one',
      organization_id: 'org_other', opens: 7, first_at: now, last_at: now },
  ]).execute();
  app = new Hono();
  registerAppActivityRoutes(app, { db, platformSecret, now: () => now });
});
afterAll(async () => destroyTestPlatformDb(db));

describe('owner app activity route', () => {
  it('returns a zero-filled daily series, totals, uniques and the top 10 referrers for the authenticated owner only', async () => {
    const response = await get('alice', 'tasks?range=7');
    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, any>;
    expect(body.rangeDays).toBe(7);
    expect(body.series).toHaveLength(7);
    expect(body.series[0]).toEqual({ day: '2026-11-21', org: 0, invited: 0, public: 0 });
    expect(body.series.at(-1)).toEqual({ day: '2026-11-27', org: 3, invited: 0, public: 0 });
    expect(body.totals).toEqual({ org: 3, invited: 0, public: 30 });
    expect(body.unique).toEqual({ org: 1, invited: 0, public: 3, publicCapped: false });
    expect(body.referrers).toHaveLength(10);
    expect(body.referrers[0]).toEqual({ host: 'alice-11.example', views: 12 });
    expect(JSON.stringify(body)).not.toContain('bob');
    const bob = await (await get('bob', 'tasks?range=90')).json() as Record<string, any>;
    expect(bob.totals).toEqual({ org: 5, invited: 0, public: 1049 });
  });

  it('lists named people newest first with stable pagination and no other owner\'s viewers', async () => {
    const first = await (await get('alice', 'tasks/people?limit=1')).json() as Record<string, any>;
    expect(first.people).toEqual([{ source: 'org', displayName: 'Member One', opens: 2, lastOpenedAt: '2026-11-27T09:00:00.000Z' }]);
    const second = await (await get('alice', `tasks/people?limit=1&cursor=${first.nextCursor}`)).json() as Record<string, any>;
    expect(second).toEqual({ people: [{ source: 'org', displayName: 'Member Two', opens: 1, lastOpenedAt: '2026-10-02T00:00:00.000Z' }] });
    expect((await (await get('alice', 'other-app/people')).json() as Record<string, any>).people).toEqual([]);
  });

  it('rejects bad credentials, collaborator delegation and invalid input with generic errors', async () => {
    expect((await app.request('/internal/containers/alice/app-activity/tasks', {
      headers: { authorization: `Bearer ${buildPlatformVerificationToken('bob', platformSecret)}` } })).status).toBe(401);
    expect((await app.request('/internal/containers/alice/app-activity/tasks')).status).toBe(401);
    for (const path of ['tasks?range=14', 'tasks?days=7', '..%2Ftasks', 'tasks/people?limit=101', 'tasks/people?cursor=not-json']) {
      const response = await get('alice', path);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'Invalid request' });
    }
    await sql`UPDATE user_machines SET access_clerk_user_ids = ARRAY['user_member_one']::text[] WHERE handle = 'alice'`.execute(db.kysely);
    try {
      expect((await get('alice', 'tasks')).status).toBe(403);
      expect((await get('alice', 'tasks', { 'x-platform-user-id': 'user_member_one',
        'x-platform-verified': buildPlatformUserProof('alice', 'user_member_one', platformSecret) })).status).toBe(403);
      expect((await get('alice', 'tasks', { 'x-platform-user-id': owners.alice.ownerId,
        'x-platform-verified': buildPlatformUserProof('alice', owners.alice.ownerId, platformSecret) })).status).toBe(200);
    } finally {
      await sql`UPDATE user_machines SET access_clerk_user_ids = ARRAY[]::text[] WHERE handle = 'alice'`.execute(db.kysely);
    }
  });

  it('deletes one owner app\'s activity on request and leaves every other owner\'s rows', async () => {
    const response = await app.request('/internal/containers/alice/app-activity/tasks', { method: 'DELETE',
      headers: { authorization: `Bearer ${buildPlatformVerificationToken('alice', platformSecret)}` } });
    expect(response.status).toBe(204);
    const remaining = await db.executor.selectFrom('app_share_activity_daily').select('owner_id').distinct().execute();
    expect(remaining).toEqual([{ owner_id: owners.bob.ownerId }]);
    expect(await db.executor.selectFrom('app_share_viewer_stats').select('owner_id').where('owner_id', '=', owners.alice.ownerId).execute()).toEqual([]);
  });

  it('account erasure removes the owner\'s activity and every row naming them as a viewer', async () => {
    await db.executor.insertInto('app_share_viewer_stats').values({ owner_id: owners.alice.ownerId,
      app_ref: 'vps:alice-machine/notes', source: 'org', viewer_id: owners.bob.ownerId, organization_id: 'org_team',
      opens: 1, first_at: now, last_at: now }).execute();
    await db.executor.updateTable('user_machines').set({ status: 'deleted', deleted_at: now.toISOString() })
      .where('clerk_user_id', '=', owners.bob.ownerId).execute();
    await eraseOwnerPlatformData(db, owners.bob.ownerId);
    for (const table of ['app_share_activity_daily', 'app_share_viewer_stats', 'app_share_referrer_daily'] as const) {
      expect(await db.executor.selectFrom(table).select('owner_id').where('owner_id', '=', owners.bob.ownerId).execute()).toEqual([]);
    }
    expect(await db.executor.selectFrom('app_share_viewer_stats').select('viewer_id')
      .where('viewer_id', '=', owners.bob.ownerId).execute()).toEqual([]);
  });
});
