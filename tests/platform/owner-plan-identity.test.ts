import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BillingEntitlement } from '../../packages/platform/src/billing.js';
import { insertUserMachine, upsertBillingEntitlement, type PlatformDB } from '../../packages/platform/src/db.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import {
  CLERK_METADATA_TIMEOUT_MS,
  OWNER_PLAN_RECONCILE_MAX_LIMIT,
  createClerkPlanMetadataWriter,
  createOwnerPlanSync,
  readOwnerPlanFacts,
  reconcileOwnerPlanIdentities,
  runOwnerPlanBackfill,
  type ClerkPlanMetadataWriter,
} from '../../packages/platform/src/owner-plan-identity.js';
import { createMetalHostsRepository } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

/**
 * Owner plan identity (ENG-520): every owner's plan reaches Clerk public
 * metadata and PostHog person properties, read from Postgres. Faults detected:
 * a Clerk write that replaces unrelated metadata, hangs without a timeout, or
 * gives up after one transient failure; a sync that writes a value the caller
 * carried instead of the committed row; and a backfill that is unbounded or
 * skips/duplicates owners between pages.
 */

const ADMITTED = new Date('2026-11-21T12:00:00.000Z');

function paid(owner: string): BillingEntitlement {
  return {
    ...buildFreeEntitlement(owner, ADMITTED), source: 'stripe', planSlug: 'matrix_starter', status: 'active',
    defaultServerType: 'cpx22', allowedServerTypes: ['cpx22'], stripeSubscriptionId: 'sub_1', stripePriceId: 'price_1',
  };
}

function okResponse(status = 200) {
  return new Response('{}', { status });
}

describe('Clerk plan metadata writer', () => {
  const facts = {
    clerkUserId: 'user_abc', matrixPlan: 'matrix_free', matrixPlanStatus: 'active',
    matrixSubstrate: 'metal', freeAdmittedAt: ADMITTED.toISOString(),
  };

  it('merges only the plan keys into public metadata with a bounded request', async () => {
    const fetch = vi.fn(async () => okResponse());
    const writer = createClerkPlanMetadataWriter({ secretKey: 'sk_test_x', fetch, sleep: async () => undefined, log: () => {} });

    await expect(writer.write(facts)).resolves.toBe(true);

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.clerk.com/v1/users/user_abc/metadata');
    expect(init.method).toBe('PATCH');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    // Only public metadata, so private and unsafe metadata are never touched; the PATCH deep-merges.
    expect(JSON.parse(String(init.body))).toEqual({
      public_metadata: { matrixPlan: 'matrix_free', matrixPlanStatus: 'active', matrixSubstrate: 'metal', freeAdmittedAt: ADMITTED.toISOString() },
    });
    expect(CLERK_METADATA_TIMEOUT_MS).toBe(10_000);
  });

  it('leaves keys it does not know untouched instead of clearing them', async () => {
    const fetch = vi.fn(async () => okResponse());
    const writer = createClerkPlanMetadataWriter({ secretKey: 'sk_test_x', fetch, sleep: async () => undefined, log: () => {} });
    await writer.write({ clerkUserId: 'user_abc', matrixPlan: 'matrix_starter', matrixPlanStatus: 'active' });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ public_metadata: { matrixPlan: 'matrix_starter', matrixPlanStatus: 'active' } });
  });

  it('retries transient failures and network errors, then succeeds', async () => {
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(okResponse(503))
      .mockResolvedValueOnce(okResponse());
    const sleep = vi.fn(async () => undefined);
    const writer = createClerkPlanMetadataWriter({ secretKey: 'sk_test_x', fetch, sleep, log: () => {} });

    await expect(writer.write(facts)).resolves.toBe(true);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('stops after the attempt limit and does not retry a client error', async () => {
    const failing = vi.fn(async () => okResponse(500));
    const writer = createClerkPlanMetadataWriter({ secretKey: 'sk_test_x', fetch: failing, sleep: async () => undefined, log: () => {} });
    await expect(writer.write(facts)).resolves.toBe(false);
    expect(failing).toHaveBeenCalledTimes(3);

    const notFound = vi.fn(async () => okResponse(404));
    const once = createClerkPlanMetadataWriter({ secretKey: 'sk_test_x', fetch: notFound, sleep: async () => undefined, log: () => {} });
    await expect(once.write(facts)).resolves.toBe(false);
    expect(notFound).toHaveBeenCalledTimes(1);
  });

  it('never sends a malformed user id to Clerk', async () => {
    const fetch = vi.fn(async () => okResponse());
    const writer = createClerkPlanMetadataWriter({ secretKey: 'sk_test_x', fetch, sleep: async () => undefined, log: () => {} });
    await expect(writer.write({ ...facts, clerkUserId: '../users/other' })).resolves.toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('logs no secret or provider body on failure', async () => {
    const log = vi.fn();
    const writer = createClerkPlanMetadataWriter({
      secretKey: 'sk_test_secret', fetch: vi.fn(async () => new Response('provider detail', { status: 400 })),
      sleep: async () => undefined, log,
    });
    await writer.write(facts);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/sk_test_secret|provider detail/);
  });
});

describe('owner plan sync and backfill', () => {
  let db: PlatformDB;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await createMetalHostsRepository(db.kysely).upsert({
      id: 'host-a', name: 'host-a', apiUrl: 'https://host-a.metal.example.test:8443', ingressHost: 'host-a.metal.example.test',
      status: 'active', memoryCapacityMib: 131072, admissionCeilingMib: 114688,
    });
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
  });

  async function seedFree(owner: string) {
    await upsertBillingEntitlement(db, buildFreeEntitlement(owner, ADMITTED));
    await insertUserMachine(db, {
      machineId: `m-${owner}`, clerkUserId: owner, handle: owner.replace('user_', ''), status: 'running',
      provisionedAt: ADMITTED.toISOString(), substrate: 'metal', metalHostId: 'host-a', hetznerServerId: null, publicIPv4: null,
    });
  }

  it('reads the plan, substrate and free admission time from Postgres', async () => {
    await seedFree('user_free1');
    await upsertBillingEntitlement(db, paid('user_paid1'));
    expect(await readOwnerPlanFacts(db, 'user_free1')).toEqual({
      clerkUserId: 'user_free1', matrixPlan: 'matrix_free', matrixPlanStatus: 'active', matrixSubstrate: 'metal',
      freeAdmittedAt: ADMITTED.toISOString(),
    });
    expect(await readOwnerPlanFacts(db, 'user_paid1')).toEqual({
      clerkUserId: 'user_paid1', matrixPlan: 'matrix_starter', matrixPlanStatus: 'active',
    });
    expect(await readOwnerPlanFacts(db, 'user_none')).toBeNull();
  });

  it('writes Clerk metadata and PostHog person properties from the stored row', async () => {
    await seedFree('user_free1');
    const write = vi.fn(async () => true);
    const capture = vi.fn();
    const sync = createOwnerPlanSync({ db, clerk: { write }, capture, log: () => {} });

    await expect(sync.sync('user_free1')).resolves.toBe(true);

    expect(write).toHaveBeenCalledWith(expect.objectContaining({ clerkUserId: 'user_free1', matrixPlan: 'matrix_free' }));
    expect(capture).toHaveBeenCalledWith({
      event: '$set', distinctId: 'user_free1',
      set: { matrix_plan: 'matrix_free', matrix_plan_status: 'active', matrix_substrate: 'metal' },
      setOnce: { free_admitted_at: ADMITTED.toISOString() },
    });
  });

  it('a throwing PostHog capture still writes Clerk and reports failure', async () => {
    await seedFree('user_free1');
    const write = vi.fn(async () => true);
    const sync = createOwnerPlanSync({ db, clerk: { write }, capture: () => { throw new Error('posthog down'); }, log: () => {} });
    await expect(sync.sync('user_free1')).resolves.toBe(false);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('a scheduled sync requested during a run reruns once and writes the latest committed plan', async () => {
    await seedFree('user_free1');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const plans: string[] = [];
    const clerk: ClerkPlanMetadataWriter = {
      async write(facts) {
        plans.push(facts.matrixPlan);
        if (plans.length === 1) await gate;
        return true;
      },
    };
    const sync = createOwnerPlanSync({ db, clerk, log: () => {} });

    sync.schedule('user_free1');
    await vi.waitFor(() => expect(plans).toHaveLength(1));
    await upsertBillingEntitlement(db, paid('user_free1'));
    sync.schedule('user_free1');
    sync.schedule('user_free1');
    release();
    await sync.drain();

    // The first run rereads after its write and catches up; the requested rerun writes the same plan again.
    expect(plans).toEqual(['matrix_free', 'matrix_starter', 'matrix_starter']);
  });

  it('a sync whose write raced a plan change (another replica, the backfill) rereads and writes the newer plan', async () => {
    await seedFree('user_free1');
    const plans: string[] = [];
    const clerk: ClerkPlanMetadataWriter = {
      async write(facts) {
        plans.push(facts.matrixPlan);
        // A live paid upgrade commits while this (older) write is in flight.
        if (plans.length === 1) await upsertBillingEntitlement(db, paid('user_free1'));
        return true;
      },
    };
    const sync = createOwnerPlanSync({ db, clerk, log: () => {} });
    await expect(sync.sync('user_free1')).resolves.toBe(true);
    expect(plans).toEqual(['matrix_free', 'matrix_starter']);
  });

  it('gives up after bounded rounds when the plan keeps changing, leaving it to the next sync or backfill', async () => {
    await seedFree('user_free1');
    let flip = false;
    const log = vi.fn();
    const clerk: ClerkPlanMetadataWriter = {
      async write() {
        flip = !flip;
        await upsertBillingEntitlement(db, flip ? paid('user_free1') : buildFreeEntitlement('user_free1', ADMITTED));
        return true;
      },
    };
    await expect(createOwnerPlanSync({ db, clerk, log }).sync('user_free1')).resolves.toBe(false);
    expect(log).toHaveBeenCalledWith('plan_sync_unsettled', { rounds: 3 });
  });

  it('counts a PostHog capture that reports failure (the backfill path)', async () => {
    await seedFree('user_free1');
    const sync = createOwnerPlanSync({ db, clerk: { write: async () => true }, capture: async () => false, log: () => {} });
    await expect(sync.sync('user_free1')).resolves.toBe(false);
  });

  it('drops scheduled syncs above the in-flight cap instead of growing without bound', async () => {
    await seedFree('user_free1');
    await seedFree('user_free2');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const write = vi.fn(async () => { await gate; return true; });
    const log = vi.fn();
    const sync = createOwnerPlanSync({ db, clerk: { write }, log, maxInFlight: 1 });

    sync.schedule('user_free1');
    sync.schedule('user_free2');
    release();
    await sync.drain();

    expect(write).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('plan_sync_dropped', { inFlight: 1 });
  });

  it('backfills every owner exactly once across bounded pages and is idempotent on rerun', async () => {
    for (const owner of ['user_c', 'user_a', 'user_b']) await seedFree(owner);
    await upsertBillingEntitlement(db, paid('user_d'));
    const synced: string[] = [];
    const sync = { sync: vi.fn(async (owner: string) => { synced.push(owner); return owner !== 'user_b'; }) };

    const first = await reconcileOwnerPlanIdentities({ db, sync, limit: 2 });
    expect(first).toEqual({ processed: 2, failed: 1, next: 'user_b' });
    const second = await reconcileOwnerPlanIdentities({ db, sync, after: first.next, limit: 2 });
    expect(second).toEqual({ processed: 2, failed: 0, next: null });
    expect(synced).toEqual(['user_a', 'user_b', 'user_c', 'user_d']);

    // A rerun writes the same facts again and retries the owner whose write failed.
    synced.length = 0;
    const rerun = await reconcileOwnerPlanIdentities({ db, sync, limit: 10 });
    expect(rerun).toEqual({ processed: 4, failed: 1, next: null });
    expect(synced).toEqual(['user_a', 'user_b', 'user_c', 'user_d']);
  });

  it('clamps the page size to at least one and at most the cap', async () => {
    for (const owner of ['user_a', 'user_b']) await seedFree(owner);
    const sync = { sync: vi.fn(async () => true) };
    expect(await reconcileOwnerPlanIdentities({ db, sync, limit: 0 })).toEqual({ processed: 1, failed: 0, next: 'user_a' });
    expect(OWNER_PLAN_RECONCILE_MAX_LIMIT).toBe(500);
  });

  it('runs pages until done or the page bound, and returns a resumable cursor', async () => {
    for (const owner of ['user_a', 'user_b', 'user_c']) await seedFree(owner);
    const sync = { sync: vi.fn(async () => true) };
    const pages: number[] = [];

    const bounded = await runOwnerPlanBackfill({ db, sync, pageSize: 1, maxPages: 2, onPage: (page) => pages.push(page.processed) });
    expect(bounded).toEqual({ processed: 2, failed: 0, next: 'user_b' });
    const rest = await runOwnerPlanBackfill({ db, sync, after: bounded.next, pageSize: 1, maxPages: 10 });
    expect(rest).toEqual({ processed: 1, failed: 0, next: null });
    expect(sync.sync.mock.calls.map(([owner]) => owner)).toEqual(['user_a', 'user_b', 'user_c']);
    expect(pages).toEqual([1, 1]);
  });
});
