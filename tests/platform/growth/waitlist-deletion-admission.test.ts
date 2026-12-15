import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';
import { AccountDeletionRepository } from '../../../packages/platform/src/account-deletion/repository.js';
import { registerGrowthRoutes } from '../../../packages/platform/src/growth/register.js';
import { destroyTestPlatformDb, growthDb, REGION } from './growth-test-db.js';

it('refuses a waitlist join when account deletion is accepted during the verified email lookup', async () => {
  const db = await growthDb();
  const owner = 'user_deleted_during_join';
  const secret = 'waitlist-deletion-admission-test-secret';
  const deletion = new AccountDeletionRepository(db.kysely, { secret });
  const capture = vi.fn();
  const readClerk = vi.fn(async () => {
    await deletion.accept({ clerkUserId: owner, appleTokens: [] }, false);
    return Response.json({
      primary_email_address_id: 'primary',
      email_addresses: [{ id: 'primary', email_address: 'owner@example.test', verification: { status: 'verified' } }],
    });
  });
  vi.stubGlobal('fetch', readClerk);
  try {
    const app = new Hono();
    registerGrowthRoutes(app, {
      db,
      env: {
        MATRIX_FLAGS: 'all',
        GROWTH_EMAIL_HMAC_SECRET: 'h'.repeat(48),
        CLERK_SECRET_KEY: 'sk_test_waitlist',
        ACCOUNT_DELETION_SECRET: secret,
      },
      resolveUserId: async () => owner,
      capture,
    });

    const result = await app.request('/api/growth/waitlist', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ region: REGION.id, useCase: 'coding' }),
    });

    expect(readClerk).toHaveBeenCalledOnce();
    expect(await deletion.get(owner)).toMatchObject({ status: 'scheduled' });
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ code: 'forbidden' });
    expect(await db.executor.selectFrom('growth_waitlist_entries').select('id').execute()).toEqual([]);
    expect(capture).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    await destroyTestPlatformDb(db);
  }
});
