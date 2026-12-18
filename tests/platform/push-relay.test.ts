import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { buildOwnedMachineVerificationToken } from '../../packages/platform/src/platform-token.js';
import { deleteExpoPushDevice, pushDevicesView, sweepPushDevices } from '../../packages/platform/src/push-devices/index.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';
import {
  createFakeExpo,
  createRelayTestApp,
  phoneHash,
  registerRelayPhone,
  relayBearer,
  relayCall,
  seedRelayMachine,
  type FakeExpo,
} from './push-relay-support.js';

// Spec 652 C3: the platform push relay. Outcomes protected here: a computer's
// relay call reaches only its own owner's phones that it listed (AC-11, AC-19),
// a phone another account holds, or that the platform removed in the last 31
// days, is never offered back for a direct send (AC-21),
// each event reaches each phone once, the per-computer limits hold, dead phones
// are disabled, and an Expo outage or a per-phone Expo rate limit never loses
// the push for the gateway's retry.

const T0 = new Date('2026-12-10T10:00:30.000Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

type App = ReturnType<typeof createRelayTestApp>;
type Phone = Awaited<ReturnType<typeof registerRelayPhone>>;

function pushBody(phones: string[], overrides: Record<string, unknown> = {}) {
  const eventId = (overrides.eventId as string | undefined) ?? '0b6c3a52-8a8e-4c49-9d0a-5f3b1c2d4e6f';
  return {
    eventId, kind: 'approval', title: 'Matrix OS', body: 'Your agent needs approval',
    target: { type: 'chat', chatId: 'chat_relay' }, collapseKey: eventId, urgency: 'normal', badge: 3,
    expiresAt: new Date(T0.getTime() + 60_000).toISOString(), sound: true, phones, ...overrides,
  };
}

async function sends(db: PlatformDB) {
  return (await sql<{ device_id: string; event_id: string; handle: string; clerk_user_id: string; status: string; ticket_id: string | null }>`
    SELECT device_id, event_id, handle, clerk_user_id, status, ticket_id FROM push_sends ORDER BY created_at, device_id`
    .execute(db.kysely)).rows;
}

async function markedAt(db: PlatformDB, hash: string): Promise<Date> {
  const [mark] = (await sql<{ removed_at: Date }>`SELECT removed_at FROM push_device_removals WHERE identity_hash = ${hash}`
    .execute(db.kysely)).rows;
  if (!mark) throw new Error('No removal mark');
  return mark.removed_at;
}

async function disabledAt(db: PlatformDB, id: string) {
  return (await sql<{ disabled_at: Date | null }>`SELECT disabled_at FROM push_devices WHERE id = ${id}`.execute(db.kysely))
    .rows[0]?.disabled_at ?? null;
}

describe('platform push relay (spec 652 C3)', () => {
  let db: PlatformDB;
  let expo: FakeExpo;
  let app: App;
  let a1: Phone;
  let a2: Phone;
  let b1: Phone;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    ({ db } = await createTestPlatformDb());
    expo = createFakeExpo();
    app = createRelayTestApp(db, expo);
    await seedRelayMachine(db, 'alice', 'user_alice');
    await seedRelayMachine(db, 'bob', 'user_bob');
    a1 = await registerRelayPhone(db, { clerkUserId: 'user_alice', seed: 'a1', at: T0 });
    a2 = await registerRelayPhone(db, { clerkUserId: 'user_alice', seed: 'a2', at: T0 });
    b1 = await registerRelayPhone(db, { clerkUserId: 'user_bob', seed: 'b1', at: T0 });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await destroyTestPlatformDb(db);
  });

  it('delivers the direct path message to a listed phone and records its ticket', async () => {
    const response = await relayCall(app, 'alice', 'push', pushBody([a1.hash], { runtimeSlot: 'primary' }));

    expect(response.status).toBe(202);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ contract: 2, accepted: 1, unmatched: [] });
    expect(expo.messages).toStrictEqual([{
      to: a1.token, title: 'Matrix OS', body: 'Your agent needs approval', sound: 'default',
      data: { v: 1, notificationId: '0b6c3a52-8a8e-4c49-9d0a-5f3b1c2d4e6f', handle: 'alice', runtimeSlot: 'primary',
        target: { type: 'chat', chatId: 'chat_relay' } },
      channelId: 'attention', interruptionLevel: 'active', collapseId: '0b6c3a52-8a8e-4c49-9d0a-5f3b1c2d4e6f',
      priority: 'high', ttl: 60, badge: 3,
    }]);
    // Until C5 the platform sends without an Expo access token.
    expect(expo.headers[0]?.get('authorization')).toBeNull();
    expect(await sends(db)).toEqual([{ device_id: a1.id, event_id: '0b6c3a52-8a8e-4c49-9d0a-5f3b1c2d4e6f', handle: 'alice',
      clerk_user_id: 'user_alice', status: 'accepted', ticket_id: expo.ticketIds[0] }]);
  });

  it('answers a repeated event as accepted without sending it again', async () => {
    const body = pushBody([a1.hash, a2.hash]);
    expect(await (await relayCall(app, 'alice', 'push', body)).json()).toEqual({ contract: 2, accepted: 2, unmatched: [] });
    const repeat = await relayCall(app, 'alice', 'push', body);

    expect(repeat.status).toBe(202);
    expect(await repeat.json()).toEqual({ contract: 2, accepted: 2, unmatched: [] });
    expect(expo.messages.map(message => message.to).sort()).toEqual([a1.token, a2.token].sort());
    expect(expo.sendRequests).toBe(1);
  });

  it('sends once per phone, to the token that phone registered most recently', async () => {
    vi.setSystemTime(new Date(T0.getTime() + 1_000));
    const rotated = await registerRelayPhone(db, { clerkUserId: 'user_alice', seed: 'a1-rotated', identity: 'identity-a1',
      at: new Date(T0.getTime() + 1_000) });

    const response = await relayCall(app, 'alice', 'push', pushBody([a1.hash]));

    expect(await response.json()).toEqual({ contract: 2, accepted: 1, unmatched: [] });
    expect(expo.messages.map(message => message.to)).toEqual([rotated.token]);
  });

  it('keeps a phone that moved to another account out of unmatched, enabled, disabled or removed, until its removal mark expires (AC-20, AC-21)', async () => {
    // The phone signed in to bob: its token moves to him, while alice's computer still lists it.
    const moved = await registerRelayPhone(db, { clerkUserId: 'user_bob', seed: 'a1', at: T0 });
    const unknown = phoneHash('never-registered');
    const push = (eventId: string) => relayCall(app, 'alice', 'push', pushBody([a1.hash, unknown], { eventId }));

    expect(await (await push(randomUUID())).json()).toEqual({ contract: 2, accepted: 0, unmatched: [unknown] });
    // Still bob's after the platform disabled it.
    await sql`UPDATE push_devices SET disabled_at = ${T0} WHERE id = ${moved.id}`.execute(db.kysely);
    expect(await (await push(randomUUID())).json()).toEqual({ contract: 2, accepted: 0, unmatched: [unknown] });
    const dismissed = await relayCall(app, 'alice', 'dismiss', { eventIds: [randomUUID()], badge: 0, phones: [a1.hash] });
    expect(await dismissed.json()).toEqual({ contract: 2, accepted: 0, unmatched: [] });
    expect(expo.messages).toEqual([]);

    // Bob turned push off on his last computer while staying signed in (signing out is the same call):
    // the registry removed his row, and its mark still keeps alice's computer from sending directly.
    await deleteExpoPushDevice(pushDevicesView(db), 'user_bob', moved.token);
    expect(await (await push(randomUUID())).json()).toEqual({ contract: 2, accepted: 0, unmatched: [unknown] });
    // The database stamps the mark with its own clock.
    const removedAt = await markedAt(db, a1.hash);
    await sweepPushDevices(pushDevicesView(db), new Date(removedAt.getTime() + 30 * DAY));
    expect(await (await push(randomUUID())).json()).toEqual({ contract: 2, accepted: 0, unmatched: [unknown] });

    // 31 days on, a computer no longer lists a phone it has not seen for 30, and the mark is swept.
    await sweepPushDevices(pushDevicesView(db), new Date(removedAt.getTime() + 31 * DAY));
    expect(await (await push(randomUUID())).json()).toEqual({ contract: 2, accepted: 0, unmatched: [a1.hash, unknown] });
    expect(expo.messages).toEqual([]);
  });

  it('keeps a removed phone out of unmatched when platform code from before the marks deletes its row (AC-21)', async () => {
    const moved = await registerRelayPhone(db, { clerkUserId: 'user_bob', seed: 'a1', at: T0 });
    // An older platform instance, still serving during a rollout or after a rollback, deletes with no mark of its own.
    await sql`DELETE FROM push_devices WHERE id = ${moved.id}`.execute(db.kysely);

    const response = await relayCall(app, 'alice', 'push', pushBody([a1.hash]));
    expect(await response.json()).toEqual({ contract: 2, accepted: 0, unmatched: [] });
    expect(expo.messages).toEqual([]);
  });

  it('sends nothing to a registered phone the computer did not list', async () => {
    await relayCall(app, 'alice', 'push', pushBody([a2.hash]));

    expect(expo.messages.map(message => message.to)).toEqual([a2.token]);
  });

  it('never reaches another owner: forged headers are ignored and only hashes no account holds come back unmatched (AC-11, AC-21)', async () => {
    const unknown = phoneHash('never-registered');
    const response = await relayCall(app, 'alice', 'push', pushBody([b1.hash, a1.hash, unknown, b1.hash]), {
      authorization: `Bearer ${relayBearer('alice')}`,
      'x-platform-user-id': 'user_bob', 'x-platform-verified': relayBearer('bob'),
      'x-matrix-push-identity': 'identity-b1', 'x-matrix-device-token': b1.token,
    });

    expect(response.status).toBe(202);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ contract: 2, accepted: 1, unmatched: [unknown] });
    expect(text).not.toContain(b1.token);
    expect(expo.messages.map(message => message.to)).toEqual([a1.token]);
    expect((await sends(db)).map(row => row.device_id)).toEqual([a1.id]);

    // Ids and tokens forged into the body are refused outright.
    for (const forged of [{ clerkUserId: 'user_bob' }, { to: b1.token }, { token: b1.token }, { deviceId: b1.id }]) {
      const refused = await relayCall(app, 'alice', 'push', { ...pushBody([b1.hash]), ...forged });
      expect(refused.status).toBe(400);
    }
    expect(expo.messages).toHaveLength(1);
  });

  it('refuses another computer\'s bearer, a missing bearer, and a computer the platform does not run', async () => {
    const statuses = [
      await relayCall(app, 'bob', 'push', pushBody([b1.hash]), { authorization: `Bearer ${relayBearer('alice')}` }),
      await relayCall(app, 'alice', 'push', pushBody([a1.hash]), {}),
      await relayCall(app, 'alice', 'push', pushBody([a1.hash]), { authorization: relayBearer('alice') }),
      await relayCall(app, 'alice', 'dismiss', { eventIds: [randomUUID()], badge: 0, phones: [a1.hash] },
        { authorization: `Bearer ${relayBearer('alice', 'another-platform-secret-0123456789')}` }),
    ];
    for (const response of statuses) {
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'unauthorized' });
    }

    await seedRelayMachine(db, 'stopped', 'user_stopped', { status: 'stopped' });
    await seedRelayMachine(db, 'deleted', 'user_deleted', { status: 'deleted', deletedAt: T0.toISOString() });
    for (const handle of ['stopped', 'deleted', 'unknown-computer']) {
      const response = await relayCall(app, handle, 'push', pushBody([a1.hash]));
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'forbidden' });
    }
    expect((await relayCall(app, 'Not_A_Handle', 'push', pushBody([a1.hash]))).status).toBe(400);
    expect(expo.sendRequests).toBe(0);
  });

  it('accepts an owned machine\'s own bearer for that machine\'s owner, and not the handle-wide one', async () => {
    const machineId = randomUUID();
    await seedRelayMachine(db, 'carol', 'user_carol', {
      machineId, runtimeSlot: 'owned-0a1b2c3d', provisioningClass: 'owned', substrate: 'owned',
      privateAddress: '0123456789abcdef.m.example.net', lastSeenAt: T0.toISOString(), runtimeTokenEpoch: 1,
    });
    const c1 = await registerRelayPhone(db, { clerkUserId: 'user_carol', seed: 'c1', at: T0 });
    const owned = buildOwnedMachineVerificationToken({ handle: 'carol', machineId, runtimeSlot: 'owned-0a1b2c3d' },
      'push-relay-platform-secret-0123456789', 1);

    const response = await relayCall(app, 'carol', 'push', pushBody([c1.hash, a1.hash]), { authorization: `Bearer ${owned}` });
    expect(await response.json()).toEqual({ contract: 2, accepted: 1, unmatched: [] });
    expect(expo.messages.map(message => message.to)).toEqual([c1.token]);

    // The handle-wide token belongs to hosted computers; carol has none running.
    expect((await relayCall(app, 'carol', 'push', pushBody([c1.hash], { eventId: randomUUID() }))).status).toBe(403);
  });

  it.each<[string, Record<string, unknown> | string]>([
    ['an unknown field', { extra: true }],
    ['no phones', { phones: [] }],
    ['seventeen phones', { phones: Array.from({ length: 17 }, (_, index) => phoneHash(`p${index}`)) }],
    ['an uppercase hash', { phones: [phoneHash('identity-a1').toUpperCase()] }],
    ['a non-uuid event id', { eventId: 'event-1', collapseKey: 'event-1' }],
    ['an unknown kind', { kind: 'marketing' }],
    ['a title over 80 characters', { title: 'x'.repeat(81) }],
    ['a body over 180 characters', { body: 'x'.repeat(181) }],
    ['a control character in the copy', { body: 'Approve\u0007now' }],
    ['a collapse key over 64 characters', { collapseKey: 'c'.repeat(65) }],
    ['an unknown urgency', { urgency: 'critical' }],
    ['a badge over 9999', { badge: 10_000 }],
    ['a negative badge', { badge: -1 }],
    ['a sound that is not a switch', { sound: 'default' }],
    ['a thread target carrying a chat id', { target: { type: 'thread', chatId: 'chat_relay' } }],
    ['an unparseable expiry', { expiresAt: 'tomorrow' }],
    ['an invalid runtime slot', { runtimeSlot: 'Primary Slot' }],
    ['a body that is not JSON', '{"eventId":'],
    ['a body over the size limit', { title: 'Matrix OS', padding: 'x'.repeat(9_000) }],
  ])('rejects a push with %s before sending or counting it', async (_name, change) => {
    const body = typeof change === 'string' ? change : { ...pushBody([a1.hash]), ...change };
    const response = await relayCall(app, 'alice', 'push', body);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_request' });
    expect(expo.sendRequests).toBe(0);
    expect((await sql`SELECT 1 FROM push_rate_windows WHERE scope LIKE 'push:%'`.execute(db.kysely)).rows).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['no event ids', { eventIds: [] }],
    ['51 event ids', { eventIds: Array.from({ length: 51 }, () => randomUUID()) }],
    ['an unknown field', { notificationIds: [randomUUID()] }],
    ['a badge over 9999', { badge: 10_000 }],
  ])('rejects a dismissal with %s', async (_name, change) => {
    const response = await relayCall(app, 'alice', 'dismiss', { eventIds: [randomUUID()], badge: 0, phones: [a1.hash], ...change });

    expect(response.status).toBe(400);
    expect(expo.sendRequests).toBe(0);
  });

  it('limits each computer to 10 pushes a minute and 60 an hour, counting dismissals apart', async () => {
    const push = () => relayCall(app, 'alice', 'push', pushBody([a1.hash], {
      eventId: randomUUID(), expiresAt: new Date(T0.getTime() + 24 * 60 * MINUTE).toISOString() }));
    for (let index = 0; index < 10; index += 1) expect((await push()).status).toBe(202);

    const limited = await push();
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('30');
    expect(await limited.json()).toEqual({ error: 'rate_limited' });
    // Another computer and the dismiss scope keep their own windows.
    expect((await relayCall(app, 'bob', 'push', pushBody([b1.hash]))).status).toBe(202);
    expect((await relayCall(app, 'alice', 'dismiss', { eventIds: [randomUUID()], badge: 0, phones: [a1.hash] })).status).toBe(202);

    for (let minute = 1; minute < 6; minute += 1) {
      vi.setSystemTime(new Date(T0.getTime() + minute * MINUTE));
      for (let index = 0; index < 10; index += 1) expect((await push()).status).toBe(202);
    }
    vi.setSystemTime(new Date(T0.getTime() + 6 * MINUTE));
    const hourly = await push();
    expect(hourly.status).toBe(429);
    expect(hourly.headers.get('retry-after')).toBe(String(60 * 60 - 6 * 60 - 30));
    expect(expo.messages.filter(message => message.to === a1.token && 'title' in message)).toHaveLength(60);
  });

  it('dismisses on the listed phones with the direct path message, 20 ids at most per message', async () => {
    const eventIds = Array.from({ length: 25 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
    const response = await relayCall(app, 'alice', 'dismiss', { eventIds, badge: 2, runtimeSlot: 'primary', phones: [a2.hash, b1.hash] });

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ contract: 2, accepted: 1, unmatched: [] });
    const dismiss = (notificationIds: string[]) => ({ to: a2.token, contentAvailable: true, _contentAvailable: true,
      priority: 'normal', ttl: 120, data: { v: 1, type: 'dismiss', handle: 'alice', runtimeSlot: 'primary', notificationIds, badge: 2 } });
    expect(expo.messages).toStrictEqual([dismiss(eventIds.slice(0, 20)), dismiss(eventIds.slice(20))]);
    expect(await sends(db)).toEqual([]);
  });

  it('disables a phone whose push ticket says DeviceNotRegistered', async () => {
    expo.ticket = message => (message.to === a1.token
      ? { status: 'error', message: `"${a1.token}" is not a registered push notification recipient`, details: { error: 'DeviceNotRegistered' } }
      : { status: 'ok', id: 'ticket-a2' });

    const response = await relayCall(app, 'alice', 'push', pushBody([a1.hash, a2.hash]));

    expect(await response.json()).toEqual({ contract: 2, accepted: 2, unmatched: [] });
    expect(await disabledAt(db, a1.id)).toEqual(T0);
    expect(await disabledAt(db, a2.id)).toBeNull();
    expect((await sends(db)).map(row => [row.device_id, row.status, row.ticket_id]).sort())
      .toEqual([[a1.id, 'error', null], [a2.id, 'accepted', 'ticket-a2']].sort());

    // The disabled phone is now unknown to the relay, so the gateway can send to it directly.
    const next = await relayCall(app, 'alice', 'push', pushBody([a1.hash], { eventId: randomUUID() }));
    expect(await next.json()).toEqual({ contract: 2, accepted: 0, unmatched: [a1.hash] });
  });

  it('disables a phone whose dismissal ticket says DeviceNotRegistered', async () => {
    expo.ticket = () => ({ status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } });

    expect((await relayCall(app, 'alice', 'dismiss', { eventIds: [randomUUID()], badge: 0, phones: [a2.hash] })).status).toBe(202);
    expect(await disabledAt(db, a2.id)).toEqual(T0);
  });

  it('retries later only the phone Expo rate-limited, and never sends again to the phone it accepted', async () => {
    expo.ticket = message => (message.to === a2.token
      ? { status: 'error', message: 'too many messages', details: { error: 'MessageRateExceeded' } }
      : { status: 'ok', id: 'ticket-a1' });

    const limited = await relayCall(app, 'alice', 'push', pushBody([a1.hash, a2.hash]));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('30');
    expect(await limited.json()).toEqual({ error: 'rate_limited' });
    // The accepted phone keeps its send; the rate-limited phone has none, so the retry sends to it.
    expect((await sends(db)).map(row => [row.device_id, row.status])).toEqual([[a1.id, 'accepted']]);
    expect(await disabledAt(db, a2.id)).toBeNull();

    expo.ticket = () => ({ status: 'ok', id: 'ticket-a2' });
    const retried = await relayCall(app, 'alice', 'push', pushBody([a1.hash, a2.hash]));
    expect(await retried.json()).toEqual({ contract: 2, accepted: 2, unmatched: [] });
    expect(expo.messages.map(message => message.to).toSorted()).toEqual([a1.token, a2.token, a2.token].toSorted());
    expect((await sends(db)).map(row => [row.device_id, row.status, row.ticket_id]).toSorted())
      .toEqual([[a1.id, 'accepted', 'ticket-a1'], [a2.id, 'accepted', 'ticket-a2']].toSorted());
  });

  it('answers 429 when Expo rate-limits a dismissal, so the computer dismisses again later', async () => {
    expo.ticket = () => ({ status: 'error', message: 'too many messages', details: { error: 'MessageRateExceeded' } });

    const limited = await relayCall(app, 'alice', 'dismiss', { eventIds: [randomUUID()], badge: 0, phones: [a2.hash] });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('30');
    expect(await disabledAt(db, a2.id)).toBeNull();
  });

  it('answers 503 when Expo is unavailable and keeps the event sendable for the retry', async () => {
    const stdout = vi.spyOn(process.stdout, 'write');
    expo.failSends(1);

    const failed = await relayCall(app, 'alice', 'push', pushBody([a1.hash]));
    expect(failed.status).toBe(503);
    const text = await failed.text();
    expect(JSON.parse(text)).toEqual({ error: 'unavailable' });
    expect(await sends(db)).toEqual([]);
    expect(stdout.mock.calls.map(call => String(call[0])).join('')).not.toContain('ExponentPushToken[leak]');

    const retried = await relayCall(app, 'alice', 'push', pushBody([a1.hash]));
    expect(await retried.json()).toEqual({ contract: 2, accepted: 1, unmatched: [] });
    expect(expo.messages.map(message => message.to)).toEqual([a1.token]);
    expect((await sends(db)).map(row => row.status)).toEqual(['accepted']);
  });

  it('answers 503 when a dismissal cannot reach Expo', async () => {
    expo.failSends(1, 502);
    expect((await relayCall(app, 'alice', 'dismiss', { eventIds: [randomUUID()], badge: 0, phones: [a1.hash] })).status).toBe(503);
  });

  it('sends nothing, directly or relayed, for an event that has already expired', async () => {
    const response = await relayCall(app, 'alice', 'push', pushBody([a1.hash, b1.hash], { expiresAt: T0.toISOString() }));

    expect(await response.json()).toEqual({ contract: 2, accepted: 0, unmatched: [] });
    expect(expo.sendRequests).toBe(0);
    expect(await sends(db)).toEqual([]);
  });

  it('builds the reply channel, Time Sensitive level, silent sound and thread target the direct path builds', async () => {
    await relayCall(app, 'alice', 'push', pushBody([a1.hash], {
      kind: 'run_failed', urgency: 'high', sound: false, target: { type: 'thread', threadId: 'thread_relay' },
      collapseKey: 'thread_relay', badge: 0, body: undefined, expiresAt: new Date(T0.getTime() + 90_500).toISOString(),
    }));

    expect(expo.messages).toStrictEqual([{
      to: a1.token, title: 'Matrix OS', sound: null,
      data: { v: 1, notificationId: '0b6c3a52-8a8e-4c49-9d0a-5f3b1c2d4e6f', handle: 'alice', target: { type: 'thread', threadId: 'thread_relay' } },
      channelId: 'replies', interruptionLevel: 'time-sensitive', collapseId: 'thread_relay', priority: 'high', ttl: 90, badge: 0,
    }]);
  });
});
