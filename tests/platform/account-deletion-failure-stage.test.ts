import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from './platform-db-test-helper.js';
import { createAccountDeletionAdapters } from '../../packages/platform/src/account-deletion/adapters.js';
import { createAccountDeletionService } from '../../packages/platform/src/account-deletion/service.js';
import { describeDeletionFailure } from '../../packages/platform/src/account-deletion/failure.js';
import { AccountDeletionOwnershipError } from '../../packages/platform/src/account-deletion/types.js';

const secret = 'deletion-stage-secret-at-least-32-bytes-long';
const apple = { teamId: 'PX4JL74Y2K', keyId: 'ABCDEF1234', serviceId: 'web.matrix', nativeClientId: 'com.matrixos.mobile',
  privateKey: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }).toString() };

describe('account deletion failure labels', () => {
  let fixture: TestPlatformDb;
  beforeAll(async () => { fixture = await createTestPlatformDb(); });
  afterAll(async () => { await destroyTestPlatformDb(fixture?.db); });

  interface Faults { user?: () => Response; memberships?: () => Response; grants?: () => Response; metadata?: object;
    apple?: typeof apple | null; lifecycle?: () => Promise<void> }
  async function failure(faults: Faults) {
    const request = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('organization_memberships')) return faults.memberships?.() ?? Response.json({ data: [], total_count: 0 });
      if (url.includes('oauth_access_tokens')) return faults.grants?.() ?? Response.json([]);
      return faults.user?.() ?? Response.json({ external_accounts: [{ id: 'e1', provider: 'oauth_apple' }],
        private_metadata: faults.metadata ?? {} });
    });
    const service = createAccountDeletionService({ db: fixture.db.kysely, secret, logError: vi.fn(),
      recipientLifecycle: faults.lifecycle,
      adapters: createAccountDeletionAdapters({ db: fixture.db, clerkSecretKey: 'clerk', r2PrefixRoot: 'matrixos-sync',
        apple: faults.apple === null ? undefined : faults.apple ?? apple, credentialSecret: secret, fetch: request }) });
    return service.schedule('user_stage').then(() => { throw new Error('expected a failure'); }, (error: unknown) => error);
  }

  it.each<[string, Faults, object]>([
    ['the Clerk user lookup', { user: () => new Response(null, { status: 500 }) },
      { stage: 'identity_lookup', errorName: 'IdentityRequestError', upstreamStatus: 500 }],
    ['the Clerk membership lookup', { memberships: () => new Response(null, { status: 403 }) },
      { stage: 'organization_check', errorName: 'IdentityRequestError', upstreamStatus: 403 }],
    ['missing Apple configuration', { apple: null }, { stage: 'apple_config', errorName: 'Error' }],
    ['an unreadable stored Apple credential', { metadata: { matrix_native_apple_credential: 'A'.repeat(80) } },
      { stage: 'apple_credential', errorName: 'Error' }],
    ['an unexpected Apple token shape', { grants: () => Response.json({ data: [] }) },
      { stage: 'apple_grant_check', errorName: 'ZodError' }],
    ['saving the request', { lifecycle: async () => { throw new TypeError('private database detail'); } },
      { stage: 'acceptance', errorName: 'TypeError' }],
  ])('names %s', async (_label, faults, expected) => {
    expect(describeDeletionFailure(await failure(faults))).toEqual(expected);
  });

  it('keeps the ownership answer intact so the caller still gets its own message', async () => {
    const error = await failure({ memberships: () => { throw new AccountDeletionOwnershipError(); } });
    expect(error).toBeInstanceOf(AccountDeletionOwnershipError);
  });

  it('labels an error from outside the known steps as unknown', () => {
    expect(describeDeletionFailure(new Error('private detail'))).toEqual({ stage: 'unknown', errorName: 'Error' });
    expect(describeDeletionFailure('private detail')).toEqual({ stage: 'unknown', errorName: 'string' });
  });
});
