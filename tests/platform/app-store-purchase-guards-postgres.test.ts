import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withAccountDeletionOwnerLock } from '../../packages/platform/src/account-deletion/admission.js';
import { createPlatformDb, type PlatformDB } from '../../packages/platform/src/db.js';
import { createPurchaseGuardWorld, HOUR, OWNER, type PurchaseGuardWorld } from './app-store-purchase-guard-world.js';

/**
 * The purchase guards of spec 2796 on actual PostgreSQL, where requests from
 * two devices really overlap. The platform runs on its own connection pool, as
 * in production: a single connection would make every request wait its turn,
 * and nothing would race. Each test gets a database of its own.
 * Faults detected: two devices on different Apple IDs both sent to Apple for
 * one account (Apple charges twice and we cannot refund); a free computer
 * started while an App Store purchase is still on its way; a notification
 * giving a purchase the region of another intent; a charge we could not apply
 * redelivered as done, so StoreKit stops asking and support never hears.
 */

describe.skipIf(!process.env.MATRIX_TEST_POSTGRES_URL)('App Store purchase guards on actual PostgreSQL', () => {
  let admin: pg.Pool | undefined;
  let databaseName: string | undefined;
  let opened: PlatformDB | undefined;
  let db: PlatformDB;
  let world: PurchaseGuardWorld;

  beforeEach(async () => {
    const url = new URL(process.env.MATRIX_TEST_POSTGRES_URL!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !url.pathname.includes('test')) {
      throw new Error('Disposable loopback test PostgreSQL required');
    }
    admin = new pg.Pool({ connectionString: url.href, max: 1 });
    databaseName = `appstore_guards_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    url.pathname = `/${databaseName}`;
    opened = db = createPlatformDb(url.href);
    await db.ready;
    world = await createPurchaseGuardWorld(db);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    const [pool, name, platform] = [admin, databaseName, opened];
    [admin, databaseName, opened] = [undefined, undefined, undefined];
    try {
      await platform?.destroy();
      if (name) await pool?.query(`DROP DATABASE "${name}"`);
    } finally {
      await pool?.end();
    }
  });

  /** Holds one of the owner's locks in its own transaction until released. */
  async function holdLock(take: (trx: PlatformDB) => Promise<void>) {
    let release = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    let taken = () => {};
    const isTaken = new Promise<void>((resolve) => { taken = resolve; });
    const held = db.transaction(async (trx) => {
      await take(trx);
      taken();
      await released;
    });
    await isTaken;
    return async () => { release(); await held; };
  }

  /** Waits until `count` connections are queued behind advisory locks in this database. */
  async function waiting(count: number) {
    await vi.waitFor(async () => {
      const { rows } = await sql<{ waiting: number }>`
        SELECT count(*)::int AS waiting FROM pg_locks
        WHERE locktype = 'advisory' AND NOT granted
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
      `.execute(db.executor);
      expect(rows[0]!.waiting).toBe(count);
    }, { timeout: 10_000, interval: 20 });
  }

  describe('one plan purchase outstanding per owner', () => {
    it('sends one of two devices to Apple when both start a plan at once, and tells the other nothing was charged', async () => {
      const [phone, tablet] = [world.platformInstance(), world.platformInstance()];
      const start = (device: typeof phone) => device.post('/app-store/intents', {
        kind: 'plan', planSlug: 'matrix_builder', regionSlug: 'region_hel1',
      });

      // Both requests are read while the owner's lock is held, so both pass every check before either inserts.
      const release = await holdLock((trx) => withAccountDeletionOwnerLock(trx, OWNER, async () => {}));
      const answers = Promise.all([start(phone), start(tablet)]);
      await waiting(2);
      await release();

      const [first, second] = (await answers).sort((a, b) => a.status - b.status);
      expect(first).toMatchObject({ status: 201, body: { intentId: expect.any(String) } });
      expect(second).toMatchObject({ status: 409, body: { code: 'purchase_in_progress' } });
      expect((await world.intents()).map((intent) => intent.status)).toEqual(['open']);
    });

    it('lets the device holding the purchase start it again, and keeps the one it replaced on record', async () => {
      const first = await world.intent();
      expect(first.status).toBe(201);

      expect((await world.intent({ planSlug: 'matrix_max' })).body.code).toBe('purchase_in_progress');
      const retry = await world.intent({ planSlug: 'matrix_max', replacesIntentId: first.body.intentId });

      expect(retry.status).toBe(201);
      expect((await world.intents()).map((intent) => [intent.intent_id, intent.status])).toEqual([
        [first.body.intentId, 'replaced'], [retry.body.intentId, 'open'],
      ]);
    });

    it('frees the place once StoreKit proved nothing was bought, or the intent lapsed', async () => {
      const first = await world.intent();
      expect(await world.post('/app-store/intents/release', { intentId: first.body.intentId }))
        .toMatchObject({ status: 200, body: { released: true } });
      expect((await world.intent()).status).toBe(201);

      world.clock = new Date(world.clock.getTime() + 24 * HOUR + 1);
      expect((await world.intent()).status).toBe(201);
      expect((await world.intents()).map((intent) => intent.status)).toEqual(['released', 'expired', 'open']);
    });

    it('releases only an outstanding plan intent of the caller', async () => {
      const mine = await world.intent();
      const theirs = await world.intent({}, 'user_appstoreother');
      expect(await world.post('/app-store/intents/release', { intentId: theirs.body.intentId }))
        .toMatchObject({ status: 200, body: { released: false } });
      expect(await world.post('/app-store/intents/release', { intentId: 'not-a-uuid' })).toMatchObject({ status: 400 });
      expect((await world.intents()).map((intent) => intent.status)).toEqual(['open', 'open']);
      expect(mine.status).toBe(201);
    });
  });

  describe('the free plan waits for an outstanding purchase', () => {
    beforeEach(async () => { await world.inviteToFree(); });

    it('refuses the free plan while an App Store purchase is outstanding, and offers it again once released', async () => {
      const intent = await world.intent();
      const free = world.freeAdmission();

      expect(await free.isEligible(OWNER)).toBe(false);
      expect((await free.provision({ clerkUserId: OWNER, handle: 'appstorebuyer' })).kind).toBe('checkout_pending');

      await world.post('/app-store/intents/release', { intentId: intent.body.intentId });
      expect(await free.isEligible(OWNER)).toBe(true);
    });

    /** Queues the purchase and the free start behind the owner's lock in the order given, then lets them run. */
    async function race(order: 'purchase first' | 'free first') {
      const release = await holdLock((trx) => withAccountDeletionOwnerLock(trx, OWNER, async () => {}));
      const startPurchase = () => world.intent();
      const startFree = () => world.freeAdmission().provision({ clerkUserId: OWNER, handle: 'appstorebuyer' });
      const first = order === 'purchase first' ? startPurchase() : startFree();
      await waiting(1);
      const second = order === 'purchase first' ? startFree() : startPurchase();
      await waiting(2);
      await release();
      const [a, b] = await Promise.all([first, second]);
      return order === 'purchase first'
        ? { intent: a as Awaited<ReturnType<typeof startPurchase>>, admission: b as Awaited<ReturnType<typeof startFree>> }
        : { intent: b as Awaited<ReturnType<typeof startPurchase>>, admission: a as Awaited<ReturnType<typeof startFree>> };
    }

    it('keeps the free plan out when an App Store purchase reserves first in a race', async () => {
      const { intent, admission } = await race('purchase first');
      expect(intent.status).toBe(201);
      expect(admission.kind).toBe('checkout_pending');
    });

    it('refuses the App Store purchase as an upgrade when the free plan is admitted first in a race', async () => {
      const { intent, admission } = await race('free first');
      expect(admission.kind).not.toBe('checkout_pending');
      expect(intent).toMatchObject({ status: 409, body: { code: 'free_upgrade_unavailable' } });
    });
  });
});
