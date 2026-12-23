import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { signAppStoreJws, transactionPayload } from './app-store-test-chain.js';
import { createPurchaseGuardWorld, HOUR, NOW, type PurchaseGuardWorld } from './app-store-purchase-guard-world.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

/**
 * Purchase guards of spec 2796 that need no race: charges we could not
 * apply, consent before Restore links a purchase, and the region a purchase
 * takes. Through the real routes, Apple's webhook and Postgres (PGlite when
 * no fixture server is set).
 * Faults detected: a charge we did not apply answered as done (StoreKit stops
 * asking and support never hears) or paged on every launch; Restore reporting
 * "restored" or "nothing to restore" for a charge it could not apply; Restore
 * linking a purchase with no account to whoever is signed in without asking;
 * a notification giving a purchase the region of a different intent, and the
 * app's later post unable to correct it.
 */

const OTID = '2000000900000001';

describe('App Store purchase guards', () => {
  let db: PlatformDB;
  let world: PurchaseGuardWorld;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    world = await createPurchaseGuardWorld(db);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await destroyTestPlatformDb(db);
  });

  const transactions = (signedTransaction: string, intentId?: string) =>
    world.post('/app-store/transactions', { signedTransaction, ...(intentId ? { intentId } : {}) });
  const restore = (signedTransactions: string[], claim?: boolean) =>
    world.post('/app-store/restore', { signedTransactions, ...(claim === undefined ? {} : { claim }) });

  describe('a charge we could not apply', () => {
    it('answers a free owner\'s redelivered purchase as not applied again, pages once, and applies it once the free plan is gone', async () => {
      await world.joinFreePlan();
      const signedTransaction = await world.purchase();

      expect(await transactions(signedTransaction)).toMatchObject({ status: 200, body: { status: 'pending' } });
      // StoreKit delivers it again on every launch until the app finishes it.
      expect(await transactions(signedTransaction)).toMatchObject({ status: 200, body: { status: 'pending' } });
      expect(await transactions(signedTransaction)).toMatchObject({ status: 200, body: { status: 'pending' } });
      expect(world.pages()).toEqual(['app_store.free_owner_subscribed']);
      expect(await world.transactions()).toEqual([{ transaction_id: OTID, outcome: 'refused' }]);

      await world.leaveFreePlan();
      expect(await transactions(signedTransaction)).toMatchObject({ status: 200, body: { status: 'active' } });
      expect(await world.transactions()).toEqual([{ transaction_id: OTID, outcome: 'fulfilled' }]);
      expect(await world.access()).toBe(true);
      expect(world.pages()).toEqual(['app_store.free_owner_subscribed']);
    });

    it('answers a second Apple ID\'s redelivered plan as billed elsewhere again, and pages support once', async () => {
      expect((await transactions(await world.purchase())).body.status).toBe('active');
      const second = await world.purchase({ transactionId: '2000000900000900', originalTransactionId: '2000000900000900' });

      for (let delivery = 0; delivery < 3; delivery += 1) {
        expect(await transactions(second)).toMatchObject({ status: 409, body: { code: 'billed_elsewhere' } });
      }
      expect(world.pages()).toEqual(['app_store.paid_source_conflict']);
      expect(await world.transactions()).toEqual([
        { transaction_id: OTID, outcome: 'fulfilled' }, { transaction_id: '2000000900000900', outcome: 'refused' },
      ]);
    });

    it('pages once for a charge Apple keeps announcing, answers the app the same, and records it applied once it is', async () => {
      await world.joinFreePlan();
      const transaction = transactionPayload({ appAccountToken: await world.tokenOf() });

      expect(await world.appleAnnounces(transaction)).toBe(200);
      expect(await world.appleAnnounces(transaction)).toBe(200);
      expect(await transactions(await signAppStoreJws(transaction))).toMatchObject({ status: 200, body: { status: 'pending' } });
      expect(world.pages()).toEqual(['app_store.free_owner_subscribed']);
      expect(await world.transactions()).toEqual([{ transaction_id: OTID, outcome: 'refused' }]);

      await world.leaveFreePlan();
      expect(await world.appleAnnounces(transaction)).toBe(200);
      expect(await world.transactions()).toEqual([{ transaction_id: OTID, outcome: 'fulfilled' }]);
      expect(await world.access()).toBe(true);
    });

    it('reports in Restore a charge Apple took that this account could not take, apart from restored ones', async () => {
      expect((await transactions(await world.purchase())).body.status).toBe('active');
      const second = await world.purchase({ transactionId: '2000000900000900', originalTransactionId: '2000000900000900' });

      expect(await restore([await world.purchase(), second])).toMatchObject({
        status: 200, body: { restored: 1, notApplied: 1, nothingFound: 0, unclaimed: 0 },
      });
    });

    it('counts a free owner\'s charge as not applied in Restore, never as restored', async () => {
      await world.joinFreePlan();
      expect(await restore([await world.purchase()])).toMatchObject({
        status: 200, body: { restored: 0, notApplied: 1, pending: 0 },
      });
    });
  });

  describe('Restore names the account before it claims', () => {
    beforeEach(() => {
      world.apple.subscriptions.set(OTID, transactionPayload());
    });

    it('reports a purchase with no account as unclaimed and links nothing until the owner agrees', async () => {
      const unowned = await signAppStoreJws(transactionPayload());

      expect(await restore([unowned])).toMatchObject({ status: 200, body: { restored: 0, unclaimed: 1, nothingFound: 0 } });
      expect(await world.transactions()).toEqual([]);
      expect(await world.subscriptions()).toEqual([]);
      expect(world.apple.tokenUpdates).toEqual([]);

      expect(await restore([unowned], true)).toMatchObject({ status: 200, body: { restored: 1, unclaimed: 0 } });
      expect(await world.subscriptions()).toMatchObject([{ original_transaction_id: OTID, clerk_user_id: 'user_appstorebuyer' }]);
      expect(world.apple.tokenUpdates).toHaveLength(1);
      expect(await world.access()).toBe(true);
    });

    it('applies a purchase already tied to this account without asking', async () => {
      expect(await restore([await world.purchase()])).toMatchObject({ status: 200, body: { restored: 1, unclaimed: 0 } });
      expect(world.apple.tokenUpdates).toEqual([]);
    });
  });

  describe('the region comes from the right purchase', () => {
    /** Intents opened an hour before Apple's purchase date, as the app opens them. */
    async function intentsBeforePurchase(regions: string[]) {
      world.clock = new Date(NOW.getTime() - HOUR);
      const ids: string[] = [];
      for (const regionSlug of regions) {
        const answer = await world.intent({ regionSlug, ...(ids.length ? { replacesIntentId: ids.at(-1) } : {}) });
        expect(answer.status).toBe(201);
        ids.push(answer.body.intentId as string);
      }
      world.clock = NOW;
      return ids;
    }

    it('leaves the region unset when the purchase could come from intents in two regions, then takes the one the app names', async () => {
      const [, ash] = await intentsBeforePurchase(['region_hel1', 'region_ash']);
      const transaction = transactionPayload({ appAccountToken: await world.tokenOf() });

      expect(await world.appleAnnounces(transaction)).toBe(200);
      expect(await world.subscriptionRegion()).toBeNull();

      expect(await transactions(await signAppStoreJws(transaction), ash))
        .toMatchObject({ status: 200, body: { status: 'already_processed' } });
      expect(await world.subscriptionRegion()).toBe('region_ash');
      expect((await world.intents()).map((intent) => intent.status)).toEqual(['replaced', 'fulfilled']);
    });

    it('takes the region when every intent that could have made the purchase names it', async () => {
      await intentsBeforePurchase(['region_hel1', 'region_hel1']);
      expect(await world.appleAnnounces(transactionPayload({ appAccountToken: await world.tokenOf() }))).toBe(200);
      expect(await world.subscriptionRegion()).toBe('region_hel1');
    });

    it('keeps a region the owner already chose when the app names its intent later', async () => {
      const [, ash] = await intentsBeforePurchase(['region_hel1', 'region_ash']);
      const transaction = transactionPayload({ appAccountToken: await world.tokenOf() });
      await world.appleAnnounces(transaction);
      expect(await world.post('/app-store/region', { regionSlug: 'region_nbg1' })).toMatchObject({ status: 200 });

      await transactions(await signAppStoreJws(transaction), ash);
      expect(await world.subscriptionRegion()).toBe('region_nbg1');
    });
  });
});
