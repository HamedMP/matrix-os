import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eraseOwnerPlatformData } from '../../packages/platform/src/account-deletion/cleanup-data.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import {
  pushDevicesView,
  runPushReceiptPass,
  startPushReceiptJob,
} from '../../packages/platform/src/push-devices/index.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';
import {
  createFakeExpo,
  createRelayTestApp,
  registerRelayPhone,
  relayCall,
  seedRelayMachine,
  type FakeExpo,
} from './push-relay-support.js';

// Spec 652 C3: Expo receipts and push_sends retention. Outcomes protected here:
// a phone Expo reports as gone stops receiving relay sends, a phone that
// registered again after the send keeps them, sends stay bounded to 7 days,
// an Expo outage leaves receipts for the next pass, account erasure removes an
// owner's sends, and the job's timer ends with the platform.

const T0 = new Date('2026-12-10T10:00:30.000Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const at = (offsetMs: number) => new Date(T0.getTime() + offsetMs);

type Phone = Awaited<ReturnType<typeof registerRelayPhone>>;

function pushBody(phones: string[]) {
  const eventId = randomUUID();
  return {
    eventId, kind: 'reply_finished', title: 'Matrix OS', body: 'Your agent finished a reply',
    target: { type: 'chat', chatId: 'chat_receipts' }, collapseKey: 'chat_receipts', urgency: 'normal', badge: 1,
    expiresAt: new Date(Date.now() + DAY).toISOString(), sound: true, phones,
  };
}

async function rows(db: PlatformDB) {
  return (await sql<{ device_id: string; status: string; ticket_id: string | null; created_at: Date }>`
    SELECT device_id, status, ticket_id, created_at FROM push_sends ORDER BY created_at, device_id`.execute(db.kysely)).rows;
}

async function disabledAt(db: PlatformDB, id: string) {
  return (await sql<{ disabled_at: Date | null }>`SELECT disabled_at FROM push_devices WHERE id = ${id}`.execute(db.kysely))
    .rows[0]?.disabled_at ?? null;
}

describe('platform push receipts and retention (spec 652 C3)', () => {
  let db: PlatformDB;
  let expo: FakeExpo;
  let app: ReturnType<typeof createRelayTestApp>;
  let a1: Phone;
  let a2: Phone;

  async function pushAt(offsetMs: number, phones = [a1.hash, a2.hash]) {
    vi.setSystemTime(at(offsetMs));
    const response = await relayCall(app, 'alice', 'push', pushBody(phones));
    expect(response.status).toBe(202);
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    ({ db } = await createTestPlatformDb());
    expo = createFakeExpo();
    app = createRelayTestApp(db, expo);
    await seedRelayMachine(db, 'alice', 'user_alice');
    a1 = await registerRelayPhone(db, { clerkUserId: 'user_alice', seed: 'a1', at: T0 });
    a2 = await registerRelayPhone(db, { clerkUserId: 'user_alice', seed: 'a2', at: T0 });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await destroyTestPlatformDb(db);
  });

  it('checks receipts once a send is 15 minutes old and disables a phone Expo no longer reaches', async () => {
    await pushAt(0);
    const [ticketA1, ticketA2] = expo.ticketIds;
    expo.receipts.set(ticketA1!, { status: 'error', message: 'not registered', details: { error: 'DeviceNotRegistered' } });
    expo.receipts.set(ticketA2!, { status: 'ok' });

    await runPushReceiptPass(pushDevicesView(db), expo.client, at(14 * MINUTE));
    expect(expo.receiptRequests).toEqual([]);

    const result = await runPushReceiptPass(pushDevicesView(db), expo.client, at(16 * MINUTE));
    expect(expo.receiptRequests.map(ids => [...ids].sort())).toEqual([[ticketA1, ticketA2].sort()]);
    expect(result).toMatchObject({ checked: 2, disabled: 1 });
    expect((await rows(db)).map(row => [row.device_id, row.status]).sort())
      .toEqual([[a1.id, 'receipt_error'], [a2.id, 'receipt_ok']].sort());
    expect(await disabledAt(db, a1.id)).toEqual(at(16 * MINUTE));
    expect(await disabledAt(db, a2.id)).toBeNull();

    // A settled receipt is never asked for again.
    await runPushReceiptPass(pushDevicesView(db), expo.client, at(30 * MINUTE));
    expect(expo.receiptRequests).toHaveLength(1);
  });

  it('keeps a phone that registered again after the send it failed', async () => {
    await pushAt(0, [a1.hash]);
    expo.receipts.set(expo.ticketIds[0]!, { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } });
    await registerRelayPhone(db, { clerkUserId: 'user_alice', seed: 'a1', at: at(5 * MINUTE) });

    await runPushReceiptPass(pushDevicesView(db), expo.client, at(16 * MINUTE));

    expect((await rows(db)).map(row => row.status)).toEqual(['receipt_error']);
    expect(await disabledAt(db, a1.id)).toBeNull();
  });

  it('leaves receipts pending when Expo cannot answer, and still prunes', async () => {
    await pushAt(-8 * DAY, [a2.hash]);
    await pushAt(0, [a1.hash]);
    const failing = { getReceipts: vi.fn(async () => { throw new Error('Expo push service unavailable'); }) };

    const result = await runPushReceiptPass(pushDevicesView(db), failing, at(16 * MINUTE));

    expect(failing.getReceipts).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ checked: 0, pruned: 1 });
    expect((await rows(db)).map(row => [row.device_id, row.status])).toEqual([[a1.id, 'accepted']]);
  });

  it('keeps sends for 7 days and stops asking for receipts Expo no longer holds', async () => {
    await pushAt(-8 * DAY, [a1.hash]);
    await pushAt(-6 * DAY, [a1.hash]);
    await pushAt(-2 * DAY, [a2.hash]);

    const result = await runPushReceiptPass(pushDevicesView(db), expo.client, T0);

    expect(result).toMatchObject({ checked: 0, pruned: 1 });
    expect((await rows(db)).map(row => row.created_at)).toEqual([at(-6 * DAY), at(-2 * DAY)]);
    // Expo keeps receipts for a day; older accepted sends are left to retention.
    expect(expo.receiptRequests).toEqual([]);
  });

  it('pages through more than one receipt batch in a pass', async () => {
    const ids = Array.from({ length: 1_005 }, (_, index) => `ticket-bulk-${index}`);
    const view = pushDevicesView(db);
    await view.insertInto('push_sends').values(ids.map((ticket, index) => ({
      id: randomUUID(), clerk_user_id: 'user_alice', handle: 'alice', event_id: randomUUID(), device_id: index % 2 ? a1.id : a2.id,
      ticket_id: ticket, status: 'accepted', created_at: at(-60 * MINUTE + index),
    }))).execute();
    for (const ticket of ids) expo.receipts.set(ticket, { status: 'ok' });

    const result = await runPushReceiptPass(view, expo.client, T0);

    expect(expo.receiptRequests.map(request => request.length)).toEqual([1_000, 5]);
    expect(result).toMatchObject({ checked: 1_005, disabled: 0 });
    expect(new Set((await rows(db)).map(row => row.status))).toEqual(new Set(['receipt_ok']));
  });

  it('erases an owner\'s sends with their account, including sends to a phone now owned by someone else', async () => {
    await pushAt(0, [a1.hash]);
    // Another account signs in on the same phone and takes over its token.
    await registerRelayPhone(db, { clerkUserId: 'user_next', seed: 'a1', at: at(MINUTE) });
    // Erasure runs once the owner's computers are gone.
    await sql`UPDATE user_machines SET status = 'deleted', deleted_at = ${at(MINUTE).toISOString()} WHERE clerk_user_id = 'user_alice'`.execute(db.kysely);

    await eraseOwnerPlatformData(db, 'user_alice');

    expect(await rows(db)).toEqual([]);
  });

  it('runs on its interval and clears its timer on shutdown', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(T0);
    await pushAt(-20 * MINUTE, [a1.hash]);
    vi.setSystemTime(T0);
    expo.receipts.set(expo.ticketIds[0]!, { status: 'ok' });
    const timers = vi.getTimerCount();

    const job = startPushReceiptJob({ db: pushDevicesView(db), expo: expo.client, intervalMs: 5 * MINUTE });
    expect(vi.getTimerCount()).toBe(timers + 1);
    vi.advanceTimersByTime(5 * MINUTE);
    await job.drain();
    expect(expo.receiptRequests).toHaveLength(1);

    job.stop();
    expect(vi.getTimerCount()).toBe(timers);
    vi.advanceTimersByTime(30 * MINUTE);
    await job.drain();
    expect(expo.receiptRequests).toHaveLength(1);
  });
});
