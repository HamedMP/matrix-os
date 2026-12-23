import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fulfillAppStoreTransaction } from '../../packages/platform/src/app-store/fulfillment.js';
import { createAppStoreVerifier } from '../../packages/platform/src/app-store/verifier.js';
import { loadRuntimeCatalog } from '../../packages/platform/src/billing.js';
import { createPlatformDb, getBillingEntitlement, upsertBillingEntitlement, type PlatformDB } from '../../packages/platform/src/db.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import { signAppStoreJws, TEST_APP_APPLE_ID, TEST_BUNDLE_ID, TEST_ROOT_DER, transactionPayload } from './app-store-test-chain.js';

/**
 * Restore claims on actual PostgreSQL (spec 2796). Two owners restore
 * different renewals of one subscription that has no token yet. Each holds
 * only their own owner lock, so both can pass the "not linked yet" check
 * before either commits; the subscription upsert and its read-back must still
 * leave it with exactly one owner. Fault detected: the second claimant is
 * granted the first claimant's purchase.
 */

const databaseUrl = process.env.MATRIX_TEST_POSTGRES_URL;
const NOW = new Date('2026-12-14T12:00:00.000Z');
const FIRST = 'user_claim_first';
const SECOND = 'user_claim_second';

const verifier = createAppStoreVerifier({
  rootCertificates: [TEST_ROOT_DER], bundleId: TEST_BUNDLE_ID, appAppleId: TEST_APP_APPLE_ID,
  allowXcodeEnvironment: false, enableOnlineChecks: false,
});

describe.skipIf(!databaseUrl)('App Store Restore claims on actual PostgreSQL', () => {
  let admin: pg.Pool;
  let schema: string;
  const dbs: Record<'first' | 'second' | 'blocker', PlatformDB | undefined> = { first: undefined, second: undefined, blocker: undefined };

  beforeEach(async () => {
    const url = new URL(databaseUrl!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !url.pathname.includes('test')) {
      throw new Error('Disposable loopback test PostgreSQL required');
    }
    schema = `appstore_${randomUUID().replaceAll('-', '')}`;
    admin = new pg.Pool({ connectionString: databaseUrl, max: 1 });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    url.searchParams.set('options', `-c search_path=${schema} -c statement_timeout=10000`);
    for (const name of ['first', 'second', 'blocker'] as const) {
      url.searchParams.set('application_name', `${schema}_${name}`);
      const db = createPlatformDb(url.toString());
      dbs[name] = db;
      await db.ready;
    }
  });

  afterEach(async () => {
    for (const name of ['blocker', 'second', 'first'] as const) await dbs[name]?.destroy();
    if (schema) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.end();
  });

  /** Resolves once the named connection is waiting on a row or key lock. */
  async function waitingOnLock(name: string): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const { rows } = await admin.query<{ count: string }>(
        `SELECT count(*) AS count FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'`,
        [`${schema}_${name}`],
      );
      if (Number(rows[0]?.count) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`${name} never waited on a lock`);
  }

  const claim = async (db: PlatformDB, clerkUserId: string, transactionId: string) => fulfillAppStoreTransaction(db, {
    clerkUserId,
    transaction: await verifier.verifyTransaction(await signAppStoreJws(transactionPayload({ transactionId }))),
    claim: true,
    now: NOW,
    runtimeCatalog: loadRuntimeCatalog({}),
  });

  it('gives a tokenless subscription to the first claimant only when both claim at once', async () => {
    // Hold the first claim open after its subscription write: its entitlement write
    // waits on this uncommitted row until released.
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    const blocker = dbs.blocker!.transaction(async (trx) => {
      await upsertBillingEntitlement(trx, buildFreeEntitlement(FIRST, NOW));
      await released;
      throw new Error('roll back the blocker');
    }).catch((err: unknown) => err);

    const first = claim(dbs.first!, FIRST, '2000000900000001');
    await waitingOnLock('first');
    // The second claim sees no owner yet, then waits on the first's subscription row.
    const second = claim(dbs.second!, SECOND, '2000000900000002');
    await waitingOnLock('second');
    release();

    expect(await blocker).toMatchObject({ message: 'roll back the blocker' });
    expect(await first).toEqual({ result: 'active', claimed: true, notApplied: false });
    expect(await second).toEqual({ result: 'linked_to_another_account', claimed: false, notApplied: false });

    const subscriptions = await dbs.first!.executor.selectFrom('app_store_subscriptions')
      .select(['original_transaction_id', 'clerk_user_id']).execute();
    expect(subscriptions).toEqual([{ original_transaction_id: '2000000900000001', clerk_user_id: FIRST }]);
    const transactions = await dbs.first!.executor.selectFrom('app_store_transactions')
      .select(['transaction_id', 'clerk_user_id']).execute();
    expect(transactions).toEqual([{ transaction_id: '2000000900000001', clerk_user_id: FIRST }]);
    expect(await getBillingEntitlement(dbs.first!, SECOND)).toBeUndefined();
    expect(await getBillingEntitlement(dbs.first!, FIRST)).toMatchObject({ source: 'app_store' });
  });
});
