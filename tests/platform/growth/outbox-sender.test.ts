import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { inviteNext, getHoldByToken, claimHold } from '../../../packages/platform/src/growth/holds-repository.js';
import { joinWaitlist } from '../../../packages/platform/src/growth/waitlist-repository.js';
import { MAX_OUTBOX_ATTEMPTS, sendDueInvites } from '../../../packages/platform/src/growth/outbox-sender.js';
import { GrowthMailError, type GrowthMailer } from '../../../packages/platform/src/growth/growth-mailer.js';
import { destroyTestPlatformDb, growthDb, REGION } from './growth-test-db.js';

/**
 * Invite outbox (spec 2793 R-WL-5, §10). Faults detected: an attempt without
 * the 10 s timeout, unbounded retries, the address reaching logs, a send for a
 * hold that was already claimed, and a failed email invalidating the hold.
 */
// Relative to the real clock: claims commit against the database clock.
const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const ADDRESS = 'ava@example.com';

describe('invite outbox sender', () => {
  let db: PlatformDB;
  let logs: string[];
  beforeEach(async () => {
    db = await growthDb(5);
    logs = [];
    await joinWaitlist(db, { regionId: REGION.id, clerkUserId: 'user_a', emailHmac: 'd'.repeat(64), useCase: 'coding', now: T0 });
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  function deps(mailer: GrowthMailer, now = T0) {
    return {
      db, mailer, emails: { read: async () => ADDRESS }, now: () => now, claimTokenKey: Buffer.alloc(32, 1),
      claimUrl: (token: string) => `https://app.example/claim/${token}`, log: (message: string) => logs.push(message),
    };
  }

  it('sends once with a timeout signal and a working claim link', async () => {
    const send = vi.fn(async () => undefined);
    expect(await sendDueInvites(deps({ sendWaitlistInvite: send }))).toEqual({ sent: 1, failed: 0, retried: 0 });
    const call = (send.mock.calls[0] as unknown as [{ to: string; claimUrl: string; signal: AbortSignal; regionLabel: string }])[0];
    expect(call).toMatchObject({ to: ADDRESS, regionLabel: 'Europe' });
    expect(call.signal).toBeInstanceOf(AbortSignal);
    const token = call.claimUrl.split('/').pop()!;
    expect((await getHoldByToken(db, token, T0))?.clerkUserId).toBe('user_a');
    expect(await sendDueInvites(deps({ sendWaitlistInvite: send }))).toEqual({ sent: 0, failed: 0, retried: 0 });
  });

  it('retries a lost mail acknowledgment with the original claim link and delivery key', async () => {
    type Delivery = Parameters<GrowthMailer['sendWaitlistInvite']>[0];
    const send = vi.fn<(delivery: Delivery) => Promise<void>>()
      .mockRejectedValueOnce(new GrowthMailError('timeout')).mockResolvedValue(undefined);
    const mailer = { sendWaitlistInvite: send };
    expect(await sendDueInvites(deps(mailer))).toMatchObject({ retried: 1 });
    expect(await sendDueInvites(deps(mailer, new Date(T0.getTime() + 60_000)))).toMatchObject({ sent: 1 });

    const [first, retry] = send.mock.calls.map(([delivery]) => delivery);
    expect(retry?.claimUrl).toBe(first?.claimUrl);
    expect(first?.idempotencyKey).toEqual(expect.any(String));
    expect(retry?.idempotencyKey).toBe(first?.idempotencyKey);
    const token = first!.claimUrl.split('/').pop()!;
    expect((await getHoldByToken(db, token, T0))?.clerkUserId).toBe('user_a');
  });

  it.each(['email', 'region'])('stops an invite that expires during the %s lookup', async (stage) => {
    const send = vi.fn();
    let at = T0;
    const expires = new Date(+T0 + 48 * 3_600_000);
    const executor = db.executor.withPlugin({
      transformQuery: ({ node }) => node,
      async transformResult({ result }) {
        if (stage === 'region' && result.rows.some(row => 'invites_per_day' in row)) at = expires;
        return result;
      },
    });
    const params = deps({ sendWaitlistInvite: send });
    await sendDueInvites({ ...params, db: { ...db, executor }, now: () => at, emails: { read: async () => {
      if (stage === 'email') at = expires;
      return ADDRESS;
    } } });
    expect(send).not.toHaveBeenCalled();
    const hold = await db.executor.selectFrom('growth_waitlist_holds').select('token_hash').executeTakeFirstOrThrow();
    if (stage === 'email') expect(hold.token_hash).toBeNull();
    else expect(hold.token_hash).toEqual(expect.any(String));
  });

  it('backs off from the completion of a slow failed delivery', async () => {
    let clock = T0;
    const done = new Date(T0.getTime() + 121_000);
    const send = vi.fn(async () => {
      clock = done;
      throw new GrowthMailError('timeout');
    });
    await sendDueInvites({ ...deps({ sendWaitlistInvite: send }), now: () => clock });
    const row = await db.executor.selectFrom('growth_outbox').select(['next_at', 'attempts']).executeTakeFirstOrThrow();
    expect(row.attempts).toBe(1);
    expect(new Date(row.next_at).getTime()).toBe(done.getTime() + 60_000);
  });

  it('retries with backoff, stops after 5 attempts, keeps the hold valid and never logs the address', async () => {
    const send = vi.fn(async () => { throw new GrowthMailError('provider_unavailable'); });
    let now = T0;
    for (let attempt = 1; attempt <= MAX_OUTBOX_ATTEMPTS + 2; attempt += 1) {
      await sendDueInvites(deps({ sendWaitlistInvite: send }, now));
      now = new Date(now.getTime() + 3_600_000);
    }
    expect(send).toHaveBeenCalledTimes(MAX_OUTBOX_ATTEMPTS);
    const row = await db.executor.selectFrom('growth_outbox').selectAll().executeTakeFirstOrThrow();
    expect(row).toMatchObject({ attempts: MAX_OUTBOX_ATTEMPTS, last_error_code: 'provider_unavailable' });
    expect(row.failed_at).not.toBeNull();
    expect(logs.join('\n')).not.toContain(ADDRESS);
    expect((await claimHold(db, { clerkUserId: 'user_a', regionId: REGION.id, at: T0 })).kind).toBe('claimed');
  });

  it('fails a final attempt whose worker stopped before recording a result, once its lease ends', async () => {
    await db.executor.updateTable('growth_outbox').set({ attempts: MAX_OUTBOX_ATTEMPTS, next_at: new Date(T0.getTime() - 1).toISOString() }).execute();
    await sendDueInvites(deps({ sendWaitlistInvite: vi.fn() }));
    const row = await db.executor.selectFrom('growth_outbox').selectAll().executeTakeFirstOrThrow();
    expect(row).toMatchObject({ last_error_code: 'abandoned' });
    expect(row.failed_at).not.toBeNull();
  });

  it('does not email a hold that was already claimed in-app', async () => {
    await claimHold(db, { clerkUserId: 'user_a', regionId: REGION.id, at: T0 });
    const send = vi.fn(async () => undefined);
    await sendDueInvites(deps({ sendWaitlistInvite: send }));
    expect(send).not.toHaveBeenCalled();
  });
});
