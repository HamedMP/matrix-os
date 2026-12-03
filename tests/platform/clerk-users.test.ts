import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { createAccountDeletionRoutes } from '../../packages/platform/src/account-deletion/routes.js';
import { ensureGuardianState, getGuardianState } from '../../packages/platform/src/database/onboarding-guardian.js';
import {
  backfillClerkUsersToPlatformDb,
  buildPlatformUserFromClerkUser,
  getClerkUserHandleCandidates,
} from '../../packages/platform/src/clerk-users.js';
import {
  ensurePlatformUser,
  getPlatformUserByClerkId,
  insertUserMachine,
  type PlatformDB,
} from '../../packages/platform/src/db.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

describe('clerk user sync', () => {
  let db: PlatformDB;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
  });

  it('derives valid stable platform user fields from Clerk profiles', () => {
    const user = {
      id: 'user_2abcDEF',
      username: null,
      first_name: 'Ada',
      last_name: 'Lovelace',
      primary_email_address_id: 'email_primary',
      email_addresses: [
        { id: 'email_secondary', email_address: 'other@example.com' },
        { id: 'email_primary', email_address: 'Ada.Lovelace@example.com' },
      ],
    };

    expect(getClerkUserHandleCandidates(user)).toEqual([
      'ada-lovelace',
      'u-user-2abcdef',
    ]);
    expect(buildPlatformUserFromClerkUser(user, 'ada-lovelace')).toMatchObject({
      clerkId: 'user_2abcDEF',
      handle: 'ada-lovelace',
      displayName: 'Ada Lovelace',
      email: 'Ada.Lovelace@example.com',
      containerId: 'clerk:user_2abcDEF',
    });
  });

  it('dry-runs Clerk backfill without writing rows', async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(JSON.stringify([
        {
          id: 'user_new',
          username: 'neo',
          email_addresses: [{ id: 'email_1', email_address: 'neo@example.com' }],
        },
      ]), { status: 200, headers: { 'content-type': 'application/json' } }),
    );

    const result = await backfillClerkUsersToPlatformDb(db, {
      clerkSecretKey: 'sk_test',
      apply: false,
      fetchFn,
      logger: { log: vi.fn(), warn: vi.fn() },
    });

    expect(result).toEqual({ scanned: 1, synced: 1, skipped: 0 });
    await expect(getPlatformUserByClerkId(db, 'user_new')).resolves.toBeUndefined();
  });

  it('applies Clerk backfill idempotently and avoids handle collisions', async () => {
    await ensurePlatformUser(db, {
      clerkId: 'user_existing',
      handle: 'neo',
      displayName: 'Existing Neo',
      email: 'existing@example.com',
      containerId: 'clerk:user_existing',
    });
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(JSON.stringify([
        {
          id: 'user_new',
          username: 'neo',
          first_name: 'New',
          last_name: 'User',
          email_addresses: [{ id: 'email_1', email_address: 'neo@example.com' }],
        },
      ]), { status: 200, headers: { 'content-type': 'application/json' } }),
    );

    const result = await backfillClerkUsersToPlatformDb(db, {
      clerkSecretKey: 'sk_test',
      apply: true,
      fetchFn,
      logger: { log: vi.fn(), warn: vi.fn() },
    });

    expect(result).toEqual({ scanned: 1, synced: 1, skipped: 0 });
    await expect(getPlatformUserByClerkId(db, 'user_new')).resolves.toMatchObject({
      clerkId: 'user_new',
      handle: 'u-user-new',
      displayName: 'New User',
      email: 'neo@example.com',
      containerId: 'clerk:user_new',
    });
  });

  it('avoids handles already owned by active machines during backfill', async () => {
    await insertUserMachine(db, {
      machineId: 'machine-existing',
      clerkUserId: 'user_existing',
      handle: 'neo',
      status: 'running',
      provisionedAt: new Date().toISOString(),
    });
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(JSON.stringify([
        {
          id: 'user_new',
          username: 'neo',
          first_name: 'New',
          last_name: 'User',
          email_addresses: [{ id: 'email_1', email_address: 'neo@example.com' }],
        },
      ]), { status: 200, headers: { 'content-type': 'application/json' } }),
    );

    const result = await backfillClerkUsersToPlatformDb(db, {
      clerkSecretKey: 'sk_test',
      apply: true,
      fetchFn,
      logger: { log: vi.fn(), warn: vi.fn() },
    });

    expect(result).toEqual({ scanned: 1, synced: 1, skipped: 0 });
    await expect(getPlatformUserByClerkId(db, 'user_new')).resolves.toMatchObject({
      handle: 'u-user-new',
      containerId: 'clerk:user_new',
    });
  });

  it('does not downgrade a provisioned runtime id during backfill', async () => {
    await ensurePlatformUser(db, {
      clerkId: 'user_existing',
      handle: 'neo',
      displayName: 'Provisioned Neo',
      email: 'neo@example.com',
      containerId: 'vps:machine-1',
    });

    await ensurePlatformUser(db, buildPlatformUserFromClerkUser({
      id: 'user_existing',
      username: 'neo',
      first_name: 'Neo',
      email_addresses: [{ id: 'email_1', email_address: 'neo@example.com' }],
    }, 'neo'));

    await expect(getPlatformUserByClerkId(db, 'user_existing')).resolves.toMatchObject({
      containerId: 'vps:machine-1',
      displayName: 'Neo',
    });
  });

  it('upgrades a backfilled placeholder runtime id after provisioning', async () => {
    await ensurePlatformUser(db, {
      clerkId: 'user_existing',
      handle: 'neo',
      displayName: 'Backfilled Neo',
      email: 'neo@example.com',
      containerId: 'clerk:user_existing',
    });

    await ensurePlatformUser(db, {
      clerkId: 'user_existing',
      handle: 'neo',
      displayName: 'Provisioned Neo',
      email: 'neo@example.com',
      containerId: 'vps:machine-1',
    });

    await expect(getPlatformUserByClerkId(db, 'user_existing')).resolves.toMatchObject({
      containerId: 'vps:machine-1',
      displayName: 'Provisioned Neo',
    });
  });

  it('preserves an existing container version during later Clerk sync', async () => {
    await ensurePlatformUser(db, {
      clerkId: 'user_existing',
      handle: 'neo',
      displayName: 'Provisioned Neo',
      email: 'neo@example.com',
      containerId: 'vps:machine-1',
      containerVersion: 'v2026.06.06',
    });

    await ensurePlatformUser(db, buildPlatformUserFromClerkUser({
      id: 'user_existing',
      username: 'neo',
      first_name: 'Neo',
      email_addresses: [{ id: 'email_1', email_address: 'neo@example.com' }],
    }, 'neo'));

    await expect(getPlatformUserByClerkId(db, 'user_existing')).resolves.toMatchObject({
      containerId: 'vps:machine-1',
      containerVersion: 'v2026.06.06',
    });
  });

  it('keeps the first platform handle stable on repeated Clerk sync', async () => {
    await ensurePlatformUser(db, {
      clerkId: 'user_existing',
      handle: 'neo',
      displayName: 'Original Neo',
      email: 'neo@example.com',
      containerId: 'clerk:user_existing',
    });

    await ensurePlatformUser(db, {
      clerkId: 'user_existing',
      handle: 'new-neo',
      displayName: 'Renamed Neo',
      email: 'new-neo@example.com',
      containerId: 'clerk:user_existing',
    });

    await expect(getPlatformUserByClerkId(db, 'user_existing')).resolves.toMatchObject({
      handle: 'neo',
      displayName: 'Renamed Neo',
      email: 'new-neo@example.com',
    });
  });
});

describe('Clerk user.created starts the onboarding guardian window', () => {
  let db: PlatformDB;
  const secret = Buffer.from('s'.repeat(32));
  const owner = 'user_guardianNew';

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
  });

  function app(onUserCreated: (id: string, now: Date) => Promise<void>) {
    const service = { schedule: vi.fn(), get: vi.fn(), cancel: vi.fn(), reconcile: vi.fn(), isBlocked: vi.fn() };
    return createAccountDeletionRoutes({
      service: service as never,
      verify: async () => null,
      webhookSecret: 'whsec_' + secret.toString('base64'),
      newRequestsEnabled: true,
      onUserCreated,
    });
  }

  function deliver(target: ReturnType<typeof app>, eventId: string, signature?: string) {
    const body = JSON.stringify({ type: 'user.created', data: { id: owner, object: 'user' } });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const sig = signature ?? createHmac('sha256', secret).update(`${eventId}.${timestamp}.${body}`).digest('base64');
    return target.request('/webhooks/clerk/users', {
      method: 'POST',
      headers: { 'svix-id': eventId, 'svix-timestamp': timestamp, 'svix-signature': 'v1,' + sig },
      body,
    });
  }

  it('creates the guardian row and keeps the window on redelivery', async () => {
    const clock = [new Date('2026-12-01T10:00:00.000Z'), new Date('2026-12-02T10:00:00.000Z')];
    const target = app((id) => ensureGuardianState(db, { clerkUserId: id, now: clock.shift()! }));

    const first = await deliver(target, 'evt_created_1');
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ received: true });
    const created = await getGuardianState(db, owner);
    expect(created?.windowStartedAt).toBe('2026-12-01T10:00:00.000Z');

    expect((await deliver(target, 'evt_created_1')).status).toBe(200);
    expect((await getGuardianState(db, owner))?.windowEndsAt).toBe(created?.windowEndsAt);
  });

  it('rejects a bad signature without creating state', async () => {
    const onUserCreated = vi.fn(async () => {});
    const res = await deliver(app(onUserCreated), 'evt_created_2', Buffer.from('forged').toString('base64'));
    expect(res.status).toBe(401);
    expect(onUserCreated).not.toHaveBeenCalled();
  });

  it('returns 503 so Clerk retries when the guardian store fails', async () => {
    const res = await deliver(app(async () => { throw new Error('db down'); }), 'evt_created_3');
    expect(res.status).toBe(503);
  });
});
