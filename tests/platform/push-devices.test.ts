import { createHash, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eraseOwnerPlatformData } from '../../packages/platform/src/account-deletion/cleanup-data.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { createApp } from '../../packages/platform/src/main.js';
import {
  pushDevicesView,
  registerPushDeviceRoutes,
  startPushDeviceSweep,
  sweepPushDevices,
} from '../../packages/platform/src/push-devices/index.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';
import { stubOrchestrator } from './proxy-routing-test-utils.js';

// Spec 652 C1: the platform push device registry. Outcomes protected here: a
// phone's delivery token is reachable only by the signed-in owner who last
// registered it, the raw push identity never reaches platform storage, and
// the caps, limits, account erasure and retention sweep keep the table bounded.
// Every removal leaves a hash-only mark for 31 days, so a computer of another
// account cannot send to the phone directly meanwhile (spec 652 AC-21).

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = new Date('2026-12-10T10:00:00.000Z');

const clerk = {
  extractToken: (header?: string) => (header?.startsWith('Bearer ') ? header.slice(7) : null),
  verify: async (token: string) => (/^session:user_[a-z0-9_]+$/.test(token)
    ? { authenticated: true, userId: token.slice('session:'.length) }
    : { authenticated: false }),
};

async function removals(db: PlatformDB) {
  return (await sql<{ identity_hash: string; removed_at: Date }>`
    SELECT identity_hash, removed_at FROM push_device_removals ORDER BY removed_at, identity_hash`.execute(db.kysely)).rows;
}

function expoToken(seed: string | number): string {
  return `ExponentPushToken[${String(seed).padStart(22, 'x')}]`;
}

function identityHash(identity: string): string {
  return createHash('sha256').update(Buffer.from(identity, 'utf8')).digest('hex');
}

function registration(seed: string | number, overrides: Record<string, unknown> = {}) {
  return {
    kind: 'expo', token: expoToken(seed), identity: `identity-${seed}`, platform: 'ios',
    label: `Phone ${seed}`, appVersion: '2.4.0', ...overrides,
  };
}

type Requester = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

function call(app: Requester, method: string, user: string | null, body?: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (user) headers.authorization = `Bearer session:${user}`;
  return app.request('/api/push/devices', {
    method, headers, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
}

async function rows(db: PlatformDB) {
  return (await sql<{
    id: string; clerk_user_id: string; kind: string; token: string; identity_hash: string | null;
    platform: string; label: string; app_version: string | null; last_seen_at: Date; disabled_at: Date | null;
  }>`SELECT * FROM push_devices ORDER BY last_seen_at, token`.execute(db.kysely)).rows;
}

describe('platform push device registry (spec 652 C1)', () => {
  let db: PlatformDB;
  let clock: Date;
  let app: Hono;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    clock = T0;
    app = new Hono();
    registerPushDeviceRoutes(app, { db: pushDevicesView(db), clerk, now: () => clock });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await destroyTestPlatformDb(db);
  });

  it('is served by the platform app itself and only to a Clerk bearer session', async () => {
    const platform = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: 'push-devices-platform-secret', clerkAuth: clerk as never });

    for (const method of ['POST', 'GET', 'DELETE']) {
      const body = method === 'GET' ? undefined : method === 'POST' ? registration(1) : { token: expoToken(1) };
      const anonymous = await call(platform, method, null, body);
      expect(anonymous.status).toBe(401);
      expect(await anonymous.json()).toEqual({ error: 'unauthorized' });
      const forged = await platform.request('/api/push/devices', {
        method, headers: { authorization: 'Bearer forged-session' }, ...(body ? { body: JSON.stringify(body) } : {}),
      });
      expect(forged.status).toBe(401);
    }
    // A browser cookie alone is not enough: a cross-site form must not register a device.
    const cookieOnly = await platform.request('/api/push/devices', {
      method: 'POST', headers: { cookie: '__session=session:user_cookie', 'content-type': 'application/json' },
      body: JSON.stringify(registration(1)),
    });
    expect(cookieOnly.status).toBe(401);
    expect(await rows(db)).toEqual([]);

    const registered = await call(platform, 'POST', 'user_owner', registration(1));
    expect(registered.status).toBe(200);
    const { id } = await registered.json() as { id: string };
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(registered.headers.get('cache-control')).toBe('private, no-store');

    const listed = await call(platform, 'GET', 'user_owner');
    expect(listed.status).toBe(200);
    expect((await listed.json() as { devices: Array<{ id: string }> }).devices.map(device => device.id)).toEqual([id]);

    const removed = await call(platform, 'DELETE', 'user_owner', { token: expoToken(1) });
    expect(removed.status).toBe(204);
    expect(await rows(db)).toEqual([]);
  });

  it('stores only the SHA-256 of the push identity, never the identity itself', async () => {
    const identity = 'ExponentPushToken[first-identity-é-0001]';
    const response = await call(app, 'POST', 'user_owner', registration(1, { identity }));
    expect(response.status).toBe(200);

    const [row] = await rows(db);
    expect(row.identity_hash).toBe(identityHash(identity));
    expect(JSON.stringify(row)).not.toContain(identity);
    expect(JSON.stringify(row)).not.toContain('first-identity');
  });

  it('lists only active devices and never returns a token or identity hash', async () => {
    await call(app, 'POST', 'user_owner', registration('kept', { platform: 'android', label: 'Pixel' }));
    clock = new Date(T0.getTime() + 60_000);
    await call(app, 'POST', 'user_owner', registration('off'));
    await call(app, 'POST', 'user_other', registration('foreign'));
    await sql`UPDATE push_devices SET disabled_at = ${T0} WHERE token = ${expoToken('off')}`.execute(db.kysely);

    const response = await call(app, 'GET', 'user_owner');
    expect(response.status).toBe(200);
    const text = await response.text();
    for (const secret of [expoToken('kept'), expoToken('off'), identityHash('identity-kept'), 'identity-kept']) {
      expect(text).not.toContain(secret);
    }
    const { devices } = JSON.parse(text) as { devices: Array<Record<string, unknown>> };
    expect(devices).toEqual([{
      id: expect.any(String), kind: 'expo', platform: 'android', label: 'Pixel', appVersion: '2.4.0',
      createdAt: T0.toISOString(), lastSeenAt: T0.toISOString(),
    }]);
  });

  it.each([
    ['an extra field', { ...registration(1), extra: true }],
    ['a forged owner', { ...registration(1), clerkUserId: 'user_victim' }],
    ['a forged identity hash', { ...registration(1), identityHash: 'a'.repeat(64) }],
    ['a forged id', { ...registration(1), id: randomUUID() }],
    ['an unsupported kind', registration(1, { kind: 'webpush' })],
    ['no kind', (({ kind: _kind, ...rest }) => rest)(registration(1))],
    ['a malformed Expo token', registration(1, { token: 'ExponentPushToken[short]' })],
    ['a non-Expo token', registration(1, { token: `ExpoPushToken[${'x'.repeat(22)}]` })],
    ['an empty identity', registration(1, { identity: '' })],
    ['an identity over 512 characters', registration(1, { identity: 'i'.repeat(513) })],
    ['an unknown platform', registration(1, { platform: 'web' })],
    ['an empty label', registration(1, { label: '' })],
    ['a label of control characters only', registration(1, { label: '\u0007\n\u202e' })],
    ['a label over 64 characters', registration(1, { label: 'L'.repeat(65) })],
    ['an empty app version', registration(1, { appVersion: '' })],
    ['an app version over 32 characters', registration(1, { appVersion: '1'.repeat(33) })],
    ['an app version with control characters', registration(1, { appVersion: '2.4\n0' })],
    ['an array', [registration(1)]],
    ['malformed JSON', '{"kind":"expo",'],
    ['a body over 4 KiB', registration(1, { label: 'L'.repeat(5000) })],
  ])('rejects a registration with %s', async (_name, body) => {
    const response = await call(app, 'POST', 'user_owner', body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_request' });
    expect(await rows(db)).toEqual([]);
  });

  it('strips control and bidirectional override characters from labels', async () => {
    expect((await call(app, 'POST', 'user_owner', registration(1, { label: 'Pat\u0000’s\u202e iPhone\n' }))).status).toBe(200);
    expect((await rows(db))[0].label).toBe('Pat’s iPhone');
  });

  it('gives a re-registered token to the last registrant and re-enables it', async () => {
    const first = await (await call(app, 'POST', 'user_first', registration('shared', { identity: 'first-phone' }))).json() as { id: string };
    await sql`UPDATE push_devices SET disabled_at = ${T0}`.execute(db.kysely);

    clock = new Date(T0.getTime() + HOUR);
    const second = await call(app, 'POST', 'user_second', registration('shared', { identity: 'second-phone', label: 'Second' }));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ id: first.id });

    expect(await rows(db)).toEqual([expect.objectContaining({
      id: first.id, clerk_user_id: 'user_second', identity_hash: identityHash('second-phone'), label: 'Second',
      last_seen_at: clock, disabled_at: null,
    })]);
    expect(await (await call(app, 'GET', 'user_first')).json()).toEqual({ devices: [] });
    expect((await (await call(app, 'GET', 'user_second')).json() as { devices: unknown[] }).devices).toHaveLength(1);
  });

  it('keeps at most 16 active devices per owner by disabling the least recently seen one', async () => {
    await call(app, 'POST', 'user_neighbor', registration('neighbor'));
    for (let index = 0; index < 16; index += 1) {
      clock = new Date(T0.getTime() + (index + 1) * 60_000);
      expect((await call(app, 'POST', 'user_owner', registration(index))).status).toBe(200);
    }
    // Re-registering a device already active never evicts another one.
    clock = new Date(T0.getTime() + 30 * 60_000);
    await call(app, 'POST', 'user_owner', registration(5));
    expect((await rows(db)).filter(row => row.clerk_user_id === 'user_owner' && !row.disabled_at)).toHaveLength(16);

    clock = new Date(T0.getTime() + 40 * 60_000);
    expect((await call(app, 'POST', 'user_owner', registration('seventeenth'))).status).toBe(200);

    const owner = (await rows(db)).filter(row => row.clerk_user_id === 'user_owner');
    expect(owner.filter(row => row.disabled_at)).toEqual([expect.objectContaining({ token: expoToken(0), disabled_at: clock })]);
    expect(owner.filter(row => !row.disabled_at)).toHaveLength(16);
    expect((await rows(db)).find(row => row.clerk_user_id === 'user_neighbor')?.disabled_at).toBeNull();
    const listed = await (await call(app, 'GET', 'user_owner')).json() as { devices: unknown[] };
    expect(listed.devices).toHaveLength(16);
  });

  it('allows 30 registrations per owner per hour, counted across platform instances', async () => {
    const other = new Hono();
    registerPushDeviceRoutes(other, { db: pushDevicesView(db), clerk, now: () => clock });
    for (let index = 0; index < 30; index += 1) {
      const response = await call(index % 2 ? other : app, 'POST', 'user_owner', registration(index % 3));
      expect(response.status).toBe(200);
    }
    for (const instance of [app, other]) {
      const limited = await call(instance, 'POST', 'user_owner', registration('over'));
      expect(limited.status).toBe(429);
      expect(await limited.json()).toEqual({ error: 'rate_limited' });
    }
    expect((await rows(db)).map(row => row.token)).not.toContain(expoToken('over'));
    expect((await call(other, 'POST', 'user_neighbor', registration('neighbor'))).status).toBe(200);

    clock = new Date(T0.getTime() + HOUR);
    expect((await call(other, 'POST', 'user_owner', registration('over'))).status).toBe(200);
  });

  it('deletes only the caller’s own registration, idempotently', async () => {
    await call(app, 'POST', 'user_owner', registration('mine'));

    expect((await call(app, 'DELETE', 'user_intruder', { token: expoToken('mine') })).status).toBe(204);
    expect(await rows(db)).toHaveLength(1);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await call(app, 'DELETE', 'user_owner', { token: expoToken('mine') });
      expect(response.status).toBe(204);
      expect(await response.text()).toBe('');
    }
    expect(await rows(db)).toEqual([]);
    // Turning push off or signing out leaves only the mark: the hash and when (the database's clock), no account.
    expect(await removals(db)).toEqual([{ identity_hash: identityHash('identity-mine'), removed_at: expect.any(Date) }]);
  });

  it.each([
    ['an extra field', { token: expoToken(1), clerkUserId: 'user_victim' }],
    ['a malformed token', { token: 'ExponentPushToken[x]' }],
    ['no token', {}],
    ['malformed JSON', '{"token":'],
    ['a body over 1 KiB', { token: expoToken(1), pad: 'p'.repeat(1100) }],
  ])('rejects a removal with %s', async (_name, body) => {
    await call(app, 'POST', 'user_owner', registration(1));
    const response = await call(app, 'DELETE', 'user_owner', body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_request' });
    expect(await rows(db)).toHaveLength(1);
  });

  it('answers a generic 503 without storage details when the database fails', async () => {
    const logged: unknown[][] = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => { logged.push(args); });
    vi.spyOn(console, 'log').mockImplementation((...args) => { logged.push(args); });
    await sql`DROP TABLE push_devices CASCADE`.execute(db.kysely);

    for (const [method, body] of [['POST', registration('secret')], ['GET', undefined], ['DELETE', { token: expoToken('secret') }]] as const) {
      const response = await call(app, method, 'user_owner', body);
      expect(response.status).toBe(503);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ error: 'unavailable' });
      expect(text).not.toMatch(/push_devices|relation|postgres/i);
    }
    expect(JSON.stringify(logged)).not.toContain(expoToken('secret'));
    expect(JSON.stringify(logged)).not.toContain('identity-secret');
  });

  it('refuses with a generic 503 when Clerk is not configured', async () => {
    const unconfigured = new Hono();
    registerPushDeviceRoutes(unconfigured, { db: pushDevicesView(db) });
    const response = await call(unconfigured, 'POST', 'user_owner', registration(1));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'unavailable' });
  });
});

describe('platform push device retention (spec 652 C1)', () => {
  let db: PlatformDB;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
  });

  async function seedDevice(token: string, owner: string, lastSeen: Date, disabled: Date | null = null) {
    await sql`INSERT INTO push_devices (id, clerk_user_id, kind, token, identity_hash, platform, label, created_at, last_seen_at, disabled_at)
      VALUES (${randomUUID()}, ${owner}, 'expo', ${token}, ${identityHash(token)}, 'ios', 'Phone', ${lastSeen}, ${lastSeen}, ${disabled})`
      .execute(db.kysely);
  }

  async function seedWindow(scope: string, start: Date) {
    await sql`INSERT INTO push_rate_windows (scope, window_start, count) VALUES (${scope}, ${start}, 3)`.execute(db.kysely);
  }

  async function seedRemoval(hash: string, at: Date) {
    await sql`INSERT INTO push_device_removals (identity_hash, removed_at) VALUES (${hash}, ${at})`.execute(db.kysely);
  }

  it('account erasure deletes the owner’s devices and registration window, and nobody else’s', async () => {
    await seedDevice(expoToken('owner-active'), 'user_erased', T0);
    await seedDevice(expoToken('owner-disabled'), 'user_erased', T0, T0);
    await seedDevice(expoToken('neighbor'), 'user_neighbor', T0);
    await seedWindow('register:user_erased', T0);
    await seedWindow('register:user_neighbor', T0);

    await eraseOwnerPlatformData(db, 'user_erased');

    expect((await sql<{ token: string }>`SELECT token FROM push_devices`.execute(db.kysely)).rows)
      .toEqual([{ token: expoToken('neighbor') }]);
    expect((await sql<{ scope: string }>`SELECT scope FROM push_rate_windows`.execute(db.kysely)).rows)
      .toEqual([{ scope: 'register:user_neighbor' }]);
    // Erasure leaves only unlinked marks for the erased phones.
    expect((await removals(db)).map(removal => removal.identity_hash).toSorted())
      .toEqual([identityHash(expoToken('owner-active')), identityHash(expoToken('owner-disabled'))].toSorted());
  });

  it('disables devices unseen for 120 days, deletes those disabled for 30 days, marks them removed, and drops old rate windows and marks', async () => {
    const now = new Date('2026-12-10T12:00:00.000Z');
    await seedDevice(expoToken('unseen-121d'), 'user_owner', new Date(now.getTime() - 121 * DAY));
    await seedDevice(expoToken('unseen-120d'), 'user_owner', new Date(now.getTime() - 120 * DAY));
    await seedDevice(expoToken('seen-119d'), 'user_owner', new Date(now.getTime() - 119 * DAY));
    await seedDevice(expoToken('disabled-30d'), 'user_owner', new Date(now.getTime() - 60 * DAY), new Date(now.getTime() - 30 * DAY));
    await seedDevice(expoToken('disabled-29d'), 'user_owner', new Date(now.getTime() - 60 * DAY), new Date(now.getTime() - 29 * DAY));
    await seedWindow('register:user_owner', new Date(now.getTime() - 3 * HOUR));
    await seedWindow('register:user_other', new Date(now.getTime() - HOUR));
    await seedRemoval(identityHash('removed-31d'), new Date(now.getTime() - 31 * DAY));
    await seedRemoval(identityHash('removed-30d'), new Date(now.getTime() - 30 * DAY));

    expect(await sweepPushDevices(pushDevicesView(db), now)).toEqual({ disabled: 2, deleted: 1, rateWindows: 1, removals: 1 });

    const devices = (await sql<{ token: string; disabled_at: Date | null }>`SELECT token, disabled_at FROM push_devices ORDER BY last_seen_at`
      .execute(db.kysely)).rows;
    expect(devices).toEqual([
      { token: expoToken('unseen-121d'), disabled_at: now },
      { token: expoToken('unseen-120d'), disabled_at: now },
      { token: expoToken('seen-119d'), disabled_at: null },
      { token: expoToken('disabled-29d'), disabled_at: new Date(now.getTime() - 29 * DAY) },
    ]);
    expect((await sql<{ scope: string }>`SELECT scope FROM push_rate_windows`.execute(db.kysely)).rows)
      .toEqual([{ scope: 'register:user_other' }]);
    expect(await removals(db)).toEqual([
      { identity_hash: identityHash('removed-30d'), removed_at: new Date(now.getTime() - 30 * DAY) },
      { identity_hash: identityHash(expoToken('disabled-30d')), removed_at: expect.any(Date) },
    ]);
  });

  it('marks every deleted phone in the database itself, whatever code deletes it, and never shortens a mark (AC-21)', async () => {
    const before = new Date();
    const later = new Date(before.getTime() + 20 * DAY);
    await seedDevice(expoToken('unmarked'), 'user_owner', T0);
    await seedDevice(expoToken('marked-20d-ago'), 'user_owner', T0);
    await seedDevice(expoToken('marked-later'), 'user_owner', T0);
    await seedDevice(expoToken('kept'), 'user_other', T0);
    await seedRemoval(identityHash(expoToken('marked-20d-ago')), new Date(before.getTime() - 20 * DAY));
    await seedRemoval(identityHash(expoToken('marked-later')), later);

    // As platform code from before the marks deletes: one plain statement, no mark of its own.
    await sql`DELETE FROM push_devices WHERE clerk_user_id = 'user_owner'`.execute(db.kysely);

    const marks = new Map((await removals(db)).map(mark => [mark.identity_hash, mark.removed_at]));
    expect([...marks.keys()].toSorted()).toEqual(
      ['unmarked', 'marked-20d-ago', 'marked-later'].map(seed => identityHash(expoToken(seed))).toSorted());
    expect(marks.get(identityHash(expoToken('unmarked')))!.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(marks.get(identityHash(expoToken('marked-20d-ago')))!.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(marks.get(identityHash(expoToken('marked-later')))).toEqual(later);
  });

  it('runs the sweep on its timer and stops for good once stopped', async () => {
    const now = new Date('2026-12-10T12:00:00.000Z');
    await seedDevice(expoToken('before-stop'), 'user_owner', new Date(now.getTime() - 200 * DAY));
    const sweep = startPushDeviceSweep({ db: pushDevicesView(db), intervalMs: 10, now: () => now });
    try {
      await vi.waitFor(async () => {
        const [row] = (await sql<{ disabled_at: Date | null }>`SELECT disabled_at FROM push_devices`.execute(db.kysely)).rows;
        expect(row.disabled_at).toEqual(now);
      }, { timeout: 5_000, interval: 10 });
    } finally {
      sweep.stop();
      await sweep.drain();
    }
    await seedDevice(expoToken('after-stop'), 'user_owner', new Date(now.getTime() - 200 * DAY));
    await new Promise(resolve => setTimeout(resolve, 100));
    const after = (await sql<{ disabled_at: Date | null }>`SELECT disabled_at FROM push_devices WHERE token = ${expoToken('after-stop')}`
      .execute(db.kysely)).rows;
    expect(after).toEqual([{ disabled_at: null }]);
  });
});
