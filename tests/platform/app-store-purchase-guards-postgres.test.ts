import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withAccountDeletionOwnerLock } from '../../packages/platform/src/account-deletion/admission.js';
import { createPlatformDb, type PlatformDB } from '../../packages/platform/src/db.js';
import { createPurchaseGuardWorld, HOUR, OWNER, type PurchaseGuardWorld } from './app-store-purchase-guard-world.js';
import { signAppStoreJws, transactionPayload } from './app-store-test-chain.js';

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

  describe('a replaced purchase keeps its hold until it can no longer charge', () => {
    beforeEach(async () => { await world.inviteToFree(); });

    const release = (intentId: unknown) => world.post('/app-store/intents/release', { intentId });
    const later = (ms: number) => { world.clock = new Date(world.clock.getTime() + ms); };

    it('keeps Free and other devices out when the plan that replaced a pending one ends with nothing bought, until the first lapses', async () => {
      const pending = await world.intent();
      later(HOUR);
      const replacement = await world.intent({ planSlug: 'matrix_starter', replacesIntentId: pending.body.intentId });
      later(HOUR);

      expect(await release(replacement.body.intentId))
        .toMatchObject({ status: 200, body: { released: true, reopenedIntentId: pending.body.intentId } });
      const free = world.freeAdmission();
      expect(await free.isEligible(OWNER)).toBe(false);
      expect((await free.provision({ clerkUserId: OWNER, handle: 'appstorebuyer' })).kind).toBe('checkout_pending');
      expect((await world.intent()).body.code).toBe('purchase_in_progress');
      // The device still holds the first purchase, so it is not refused as another device.
      expect((await world.intent({ replacesIntentId: pending.body.intentId })).status).toBe(201);
    });

    it('lets Free and other devices in once the purchase the replacement gave back has lapsed', async () => {
      const pending = await world.intent();
      later(HOUR);
      const replacement = await world.intent({ planSlug: 'matrix_starter', replacesIntentId: pending.body.intentId });
      await release(replacement.body.intentId);

      later(23 * HOUR + 1);
      expect(await world.freeAdmission().isEligible(OWNER)).toBe(true);
      expect((await world.intent()).status).toBe(201);
    });

    it('gives a chain of replacements back one step at a time', async () => {
      const a = await world.intent();
      const b = await world.intent({ planSlug: 'matrix_starter', replacesIntentId: a.body.intentId });
      const c = await world.intent({ planSlug: 'matrix_max', replacesIntentId: b.body.intentId });

      expect((await release(c.body.intentId)).body).toEqual({ released: true, reopenedIntentId: b.body.intentId });
      expect((await release(b.body.intentId)).body).toEqual({ released: true, reopenedIntentId: a.body.intentId });
      expect((await release(a.body.intentId)).body).toEqual({ released: true, reopenedIntentId: null });
      expect(await world.freeAdmission().isEligible(OWNER)).toBe(true);
    });

    it('holds nothing for a purchase the device proved was not bought, when its release got no answer', async () => {
      const notBought = await world.intent();
      const next = await world.intent({ planSlug: 'matrix_starter', notBoughtIntentIds: [notBought.body.intentId] });
      expect(next.status).toBe(201);

      expect((await release(next.body.intentId)).body).toEqual({ released: true, reopenedIntentId: null });
      expect((await world.intents()).map((intent) => intent.status)).toEqual(['released', 'released']);
      expect(await world.freeAdmission().isEligible(OWNER)).toBe(true);
    });

    it('lets the device go on when the answer to its release was lost', async () => {
      const pending = await world.intent();
      const replacement = await world.intent({ planSlug: 'matrix_starter', replacesIntentId: pending.body.intentId });
      await release(replacement.body.intentId); // reopened the first; the device never heard

      const next = await world.intent({
        planSlug: 'matrix_max', notBoughtIntentIds: [replacement.body.intentId], replacesIntentId: pending.body.intentId,
      });
      expect(next.status).toBe(201);
      expect((await release(next.body.intentId)).body).toEqual({ released: true, reopenedIntentId: pending.body.intentId });
    });
  });

  describe('a purchase start whose answer was lost', () => {
    beforeEach(async () => { await world.inviteToFree(); });

    const release = (intentId: unknown) => world.post('/app-store/intents/release', { intentId });

    it('lets the same device go on when the answer to its first start was lost', async () => {
      const lost = randomUUID();
      expect((await world.intent({ intentId: lost })).body.intentId).toBe(lost); // the answer never reaches the device

      const next = await world.intent({ intentId: randomUUID(), notBoughtIntentIds: [lost] });
      expect(next.status).toBe(201);
      expect(Object.fromEntries((await world.intents()).map((intent) => [intent.intent_id, intent.status])))
        .toEqual({ [lost]: 'released', [next.body.intentId as string]: 'open' });
    });

    it('lets Free in once the device gives that start back', async () => {
      const lost = randomUUID();
      await world.intent({ intentId: lost });
      expect(await world.freeAdmission().isEligible(OWNER)).toBe(false);

      expect((await release(lost)).body).toEqual({ released: true, reopenedIntentId: null });
      expect(await world.freeAdmission().isEligible(OWNER)).toBe(true);
    });

    it('still refuses a second device while that start is outstanding', async () => {
      await world.intent({ intentId: randomUUID() });

      expect((await world.intent()).body.code).toBe('purchase_in_progress');
      expect((await world.intent({ intentId: randomUUID(), notBoughtIntentIds: [randomUUID()] })).body.code).toBe('purchase_in_progress');
    });

    it('keeps a held purchase holding when the start that replaced it is lost and the retry is cancelled', async () => {
      const pending = await world.intent();
      const lost = randomUUID();
      await world.intent({ intentId: lost, planSlug: 'matrix_starter', replacesIntentId: pending.body.intentId });

      const retry = await world.intent({ planSlug: 'matrix_max', notBoughtIntentIds: [lost], replacesIntentId: pending.body.intentId });
      expect(retry.status).toBe(201);
      expect((await release(retry.body.intentId)).body).toEqual({ released: true, reopenedIntentId: pending.body.intentId });
      expect(await world.freeAdmission().isEligible(OWNER)).toBe(false);
    });

    it('lets the device go on past an id the platform never received, on top of a held purchase', async () => {
      const pending = await world.intent();

      const next = await world.intent({ planSlug: 'matrix_starter', notBoughtIntentIds: [randomUUID()], replacesIntentId: pending.body.intentId });
      expect(next.status).toBe(201);
      expect((await release(next.body.intentId)).body).toEqual({ released: true, reopenedIntentId: pending.body.intentId });
    });

    it('answers a repeated start with the same intent, and never touches another account\'s', async () => {
      const id = randomUUID();
      expect((await world.intent({ intentId: id })).status).toBe(201);
      expect(await world.intent({ intentId: id })).toMatchObject({ status: 201, body: { intentId: id } });
      expect((await world.intents()).map((intent) => intent.intent_id)).toEqual([id]);

      expect((await world.intent({ intentId: id }, 'user_appstoreother')).body.code).toBe('purchase_in_progress');
      expect((await world.intent({ intentId: randomUUID(), notBoughtIntentIds: [id] }, 'user_appstoreother')).status).toBe(201);
      expect((await world.intents()).find((intent) => intent.intent_id === id)?.status).toBe('open');
    });

    it('does not answer a repeated start again once its intent lapsed', async () => {
      const id = randomUUID();
      await world.intent({ intentId: id });
      world.clock = new Date(world.clock.getTime() + 24 * HOUR + 1);

      expect((await world.intent({ intentId: id })).body.code).toBe('purchase_in_progress');
      expect((await world.intents()).map((intent) => intent.status)).toEqual(['expired']);
    });
  });

  describe('a replaced purchase that arrives, or whose replacement is charged and refused', () => {
    beforeEach(async () => { await world.inviteToFree(); });

    const release = (intentId: unknown) => world.post('/app-store/intents/release', { intentId });

    it('closes a purchase Apple charged that this account could not take, so the device and the server agree', async () => {
      const pending = await world.intent();
      const replacement = await world.intent({ planSlug: 'matrix_starter', replacesIntentId: pending.body.intentId });
      // The replacement is bought on another Apple ID; then Apple approves the first one too.
      const starter = await world.purchase({
        transactionId: '2000000900000002', originalTransactionId: '2000000900000002',
        productId: 'com.matrixos.mobile.plan.starter.monthly',
      });
      expect((await world.post('/app-store/transactions', { signedTransaction: starter, intentId: replacement.body.intentId })).body.status)
        .toBe('active');

      expect(await world.post('/app-store/transactions', { signedTransaction: await world.purchase(), intentId: pending.body.intentId }))
        .toMatchObject({ status: 409, body: { code: 'billed_elsewhere' } });
      expect(Object.fromEntries((await world.intents()).map((intent) => [intent.intent_id, intent.status]))).toEqual({
        [pending.body.intentId as string]: 'refused', [replacement.body.intentId as string]: 'fulfilled',
      });
    });

    it('holds the replaced purchase again when Apple charged the replacement and this account could not take it', async () => {
      const current = await world.post('/app-store/transactions', { signedTransaction: await world.purchase({
        transactionId: '2000000900000003', originalTransactionId: '2000000900000003',
        productId: 'com.matrixos.mobile.plan.starter.monthly',
      }) });
      expect(current.body.status).toBe('active');
      const pending = await world.intent({ originalTransactionId: '2000000900000003' });
      const replacement = await world.intent({ planSlug: 'matrix_max', replacesIntentId: pending.body.intentId, originalTransactionId: '2000000900000003' });
      // Bought on another Apple ID, so it is a second subscription this account cannot take.
      const elsewhere = await world.purchase({ productId: 'com.matrixos.mobile.plan.max.monthly' });
      expect(await world.post('/app-store/transactions', { signedTransaction: elsewhere, intentId: replacement.body.intentId }))
        .toMatchObject({ status: 409, body: { code: 'billed_elsewhere' } });

      expect(Object.fromEntries((await world.intents()).map((intent) => [intent.intent_id, intent.status]))).toMatchObject({
        [pending.body.intentId as string]: 'open', [replacement.body.intentId as string]: 'refused',
      });
      expect((await world.intent({ originalTransactionId: '2000000900000003' })).body.code).toBe('purchase_in_progress');
    });

    it('does not hold again for a replaced purchase that has since arrived', async () => {
      const pending = await world.intent();
      const replacement = await world.intent({ planSlug: 'matrix_starter', replacesIntentId: pending.body.intentId });
      // Apple approves the first purchase while the replacement is still on screen.
      expect((await world.post('/app-store/transactions', { signedTransaction: await world.purchase(), intentId: pending.body.intentId }))
        .body.status).toBe('active');

      expect((await release(replacement.body.intentId)).body).toEqual({ released: true, reopenedIntentId: null });
    });
  });

  describe('two accounts claim one purchase that has no account', () => {
    /** Waits until `count` connections of this database wait on any lock. */
    async function blocked(count: number) {
      await vi.waitFor(async () => {
        const { rows } = await sql<{ waiting: number }>`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND datname = current_database()
        `.execute(db.executor);
        expect(rows[0]!.waiting).toBe(count);
      }, { timeout: 10_000, interval: 20 });
    }

    it('links it to the first and tells the second it belongs to another account, without failing either', async () => {
      world.apple.subscriptions.set('2000000900000001', transactionPayload());
      const unowned = await signAppStoreJws(transactionPayload());
      const [phone, tablet] = [world.platformInstance(), world.platformInstance()];
      const claim = (device: typeof phone, owner: string) =>
        device.post('/app-store/restore', { signedTransactions: [unowned], claim: true }, owner);

      // The first claim records the purchase and then waits to store the subscription;
      // the second reads before the first commits, so both try to record it.
      const releaseTable = await holdLock(async (trx) => {
        await sql`LOCK TABLE app_store_subscriptions IN SHARE ROW EXCLUSIVE MODE`.execute(trx.executor);
      });
      const first = claim(phone, OWNER);
      await blocked(1);
      const second = claim(tablet, 'user_appstoreother');
      await blocked(2);
      await releaseTable();

      const answers = await Promise.all([first, second]);
      expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
      expect(answers.map((answer) => [answer.body.restored, answer.body.linkedElsewhere])).toEqual([[1, 0], [0, 1]]);
      expect(await world.subscriptions()).toMatchObject([{ clerk_user_id: OWNER }]);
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
