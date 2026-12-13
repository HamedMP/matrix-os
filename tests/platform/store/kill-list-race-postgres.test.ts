import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppGalleryCatalogSchema } from '../../../packages/contracts/src/app-gallery.js';
import type { StoreKillList } from '../../../packages/contracts/src/store/index.js';
import { applyKillAction, signedKillList } from '../../../packages/platform/src/store/kill-list.js';
import { seedFirstPartyListings } from '../../../packages/platform/src/store/seed-first-party.js';
import { resolveStoreSigner } from '../../../packages/platform/src/store/signing.js';
import catalogJson from '../../../home/system/app-gallery.json' with { type: 'json' };
import { createScopedPlatformDbs, freeTierPostgresUrl, type ScopedPlatformDbs } from '../free-tier-postgres-helper.js';

/**
 * Codex round 5, P1-2: two moderation actions on different listings, on separate connections. A
 * computer tells kill lists apart by sequence only, so one sequence must never name two different
 * sets of listings, whatever order the actions commit in.
 */
describe.skipIf(!freeTierPostgresUrl)('Store kill list across independent PostgreSQL connections', () => {
  let scoped: ScopedPlatformDbs;
  const signer = resolveStoreSigner({ NODE_ENV: 'test' })!;
  const [first, second] = AppGalleryCatalogSchema.parse(catalogJson).apps.slice(0, 2).map(app => `matrix:${app.id}`) as [string, string];

  beforeAll(async () => {
    scoped = await createScopedPlatformDbs('store_kill_list', 2);
    await seedFirstPartyListings(scoped.pools[0]!, AppGalleryCatalogSchema.parse(catalogJson).apps.slice(0, 2));
  }, 60_000);
  afterAll(async () => { await scoped?.close(); });

  it('publishes one set of listings per sequence when an earlier action commits last', async () => {
    const [slowDb, fastDb] = scoped.pools as [typeof scoped.pools[number], typeof scoped.pools[number]];
    const published: StoreKillList[] = [];
    const publish = async () => { published.push(await signedKillList(fastDb, signer)); };
    const firstAllocated = Promise.withResolvers<void>();
    const commitFirst = Promise.withResolvers<void>();
    // The first action has its place in the order and has yet to commit.
    const slow = slowDb.transaction(async trx => {
      const result = await applyKillAction(trx, { type: 'quarantine', listingId: first, reason: 'Malware report' }, 'operator');
      firstAllocated.resolve();
      await commitFirst.promise;
      return result;
    });
    await firstAllocated.promise;
    let fastSettled = false;
    const fast = applyKillAction(fastDb, { type: 'quarantine', listingId: second, reason: 'Malware report' }, 'operator').finally(() => { fastSettled = true; });
    try {
      // The second action waits for the first, so nothing is published out of order meanwhile.
      await new Promise(resolve => setTimeout(resolve, 300));
      expect(fastSettled).toBe(false);
      await publish();
    } finally { commitFirst.resolve(); }
    const [slowResult, fastResult] = await Promise.all([slow, fast]);
    await publish();
    expect(fastResult.sequence).toBeGreaterThan(slowResult.sequence);
    expect(published.at(-1)).toMatchObject({ sequence: fastResult.sequence, listingIds: [first, second].sort() });
    const bySequence = new Map<number, string>();
    for (const list of published) {
      const ids = JSON.stringify(list.listingIds);
      expect(bySequence.get(list.sequence) ?? ids).toBe(ids);
      bySequence.set(list.sequence, ids);
    }
    expect(published[0]!.listingIds).toEqual([]);
  });
});
