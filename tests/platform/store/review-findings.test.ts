import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { StoreSearchPageSchema, type StoreSubmission } from '../../../packages/contracts/src/store/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { memoryArtifacts } from '../../../packages/platform/src/store/artifact-store.js';
import { runChecksOnce } from '../../../packages/platform/src/store/checks-worker.js';
import { createStoreRoutes } from '../../../packages/platform/src/store/routes.js';
import { decideStoreReview, listPublisherListings, reviewQueue, submitStoreVersion } from '../../../packages/platform/src/store/submissions.js';
import { createStoreSwitch, mountMatrixStore } from '../../../packages/platform/src/store/mount.js';
import type { ServerFeatureFlags } from '../../../packages/platform/src/feature-flags/server-flags.js';
import { eraseOwnerPlatformData } from '../../../packages/platform/src/account-deletion/cleanup-data.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/** A fake private-key header assembled at runtime so no key-shaped literal is committed. */
const PEM_HEADER = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
let db: PlatformDB;
const artifacts = memoryArtifacts(64);

function submission(slug: string, files: Record<string, string>, overrides: Partial<StoreSubmission> = {}, integrations: StoreSubmission['listing']['integrations'] = []): StoreSubmission {
  const bytes = Buffer.from(JSON.stringify({ format: 'matrix-store-artifact/1', files: Object.entries(files).map(([path, text]) => ({ path, base64: Buffer.from(text).toString('base64') })) }));
  return {
    appSlug: slug, listing: { name: 'Garden', category: 'home-life', tagline: 'Plan', about: '', integrations },
    visibility: 'public', autoUpdate: true, scrubSummary: { removed: 0, kept: 0, filesChecked: 1, findingHashes: [] },
    artifact: { sha256: createHash('sha256').update(bytes).digest('hex'), base64: bytes.toString('base64') }, ...overrides,
  };
}
const ok = { 'index.html': '<html>ok</html>' };
async function drain(versionId: string) { for (let i = 0; i < 20 && (await runChecksOnce(db, artifacts)) !== versionId; i += 1) { /* next queued */ } }
async function state(versionId: string) { return (await db.executor.selectFrom('store_listing_versions').select('state').where('id', '=', versionId).executeTakeFirstOrThrow()).state; }

beforeAll(async () => { ({ db } = await createTestPlatformDb({ serializeTransactions: true })); }, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

describe('Greptile #4108 regressions', () => {
  it('a public listing cannot skip its first review by going live as a link first', async () => {
    const first = await submitStoreVersion(db, artifacts, { ownerId: 'user_a', handle: 'a', submission: submission('linkfirst', ok, { visibility: 'link' }) });
    expect(first.reviewRequired).toBe(false);
    await drain(first.versionId);
    expect(await state(first.versionId)).toBe('live');
    const second = await submitStoreVersion(db, artifacts, { ownerId: 'user_a', handle: 'a', submission: submission('linkfirst', { ...ok, 'a.txt': 'v2' }) });
    expect(second.reviewRequired).toBe(true);
  });

  it('a pending update changes nothing on the live listing until it goes live', async () => {
    const v1 = await submitStoreVersion(db, artifacts, { ownerId: 'user_b', handle: 'b', submission: submission('pending', ok, { visibility: 'link' }) });
    await drain(v1.versionId);
    await submitStoreVersion(db, artifacts, { ownerId: 'user_b', handle: 'b', submission: submission('pending', { ...ok, 'b.txt': 'v2' }, { visibility: 'public', listing: { name: 'Renamed', category: 'money', tagline: 'New', about: '', integrations: [] } }) });
    const live = await db.executor.selectFrom('store_listings').select(['name', 'visibility', 'live_version_id']).where('id', '=', v1.listingId).executeTakeFirstOrThrow();
    expect(live).toEqual({ name: 'Garden', visibility: 'link', live_version_id: v1.versionId });
  });

  it('the server rescan reads every text-looking file, not only known extensions', async () => {
    const { versionId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_c', handle: 'c', submission: submission('pem', { ...ok, 'certs/server.pem': `${PEM_HEADER}\nabc` }, { visibility: 'link' }) });
    await drain(versionId);
    expect(await state(versionId)).toBe('rejected');
  });

  it('an undeclared MatrixOS.service bridge call fails the capabilities check', async () => {
    const { versionId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_c', handle: 'c', submission: submission('bridge', { ...ok, 'app.js': "window.MatrixOS.service('gmail', 'send_email', {})" }, { visibility: 'link' }) });
    await drain(versionId);
    const check = await db.executor.selectFrom('store_checks').selectAll().where('version_id', '=', versionId).where('check_id', '=', 'capabilities').executeTakeFirstOrThrow();
    expect(check.status).toBe('failed');
  });

  it('search cursors signed with the shared secret are accepted by another instance', async () => {
    const make = () => { const h = new Hono(); h.route('/api/store/v2', createStoreRoutes({ db, cursorSecret: 's'.repeat(40), sourceKey: () => 't', ratePerMinute: 1000 })); return h; };
    for (let i = 0; i < 30; i += 1) {
      const { versionId } = await submitStoreVersion(db, artifacts, { ownerId: `user_p${i}`, handle: `p${i}`, submission: submission(`planner-${i}`, ok, { visibility: 'link', listing: { name: `Planner ${i}`, category: 'work', tagline: 'Planner', about: '', integrations: [] } }) });
      await drain(versionId);
    }
    await db.executor.updateTable('store_listings').set({ visibility: 'public' }).where('name', 'like', 'Planner%').execute();
    const page1 = StoreSearchPageSchema.parse(await (await make().request('/api/store/v2/search?q=planner')).json());
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await make().request(`/api/store/v2/search?q=planner&cursor=${page1.nextCursor}`);
    expect(page2.status).toBe(200);
  });

  it('after account deletion a pending version of a removed listing can never go live', async () => {
    const v1 = await submitStoreVersion(db, artifacts, { ownerId: 'user_gone', handle: 'gone', submission: submission('gone', ok, { visibility: 'link' }) });
    await drain(v1.versionId);
    const v2 = await submitStoreVersion(db, artifacts, { ownerId: 'user_gone', handle: 'gone', submission: submission('gone', { ...ok, 'x.js': "callIntegration('notion', 'list_pages')" }, { visibility: 'link' }, [{ service: 'notion', name: 'Notion', actions: ['list_pages'], required: true, withoutIt: '' }]) });
    expect(v2.reviewRequired).toBe(true);
    await drain(v2.versionId);
    expect(await state(v2.versionId)).toBe('in_review');
    await eraseOwnerPlatformData(db, 'user_gone');
    expect(await state(v2.versionId)).toBe('withdrawn');
    const rev = (await db.executor.selectFrom('store_listing_versions').select('revision').where('id', '=', v2.versionId).executeTakeFirstOrThrow()).revision;
    await expect(decideStoreReview(db, { versionId: v2.versionId, baseRevision: rev, reviewerId: 'r', decision: 'approved', ruleId: null, message: '' })).rejects.toMatchObject({ code: 'conflict' });
    expect((await db.executor.selectFrom('store_listings').select('status').where('id', '=', v1.listingId).executeTakeFirstOrThrow()).status).toBe('removed');
  });

  it('reviewers see the pending version\'s details, not the live listing\'s', async () => {
    const v1 = await submitStoreVersion(db, artifacts, { ownerId: 'user_q', handle: 'q', submission: submission('queue', ok, { visibility: 'link' }) });
    await drain(v1.versionId);
    const v2 = await submitStoreVersion(db, artifacts, { ownerId: 'user_q', handle: 'q', submission: submission('queue', { ...ok, 'q.txt': 'v2' }, { visibility: 'public', listing: { name: 'Queue Pro', category: 'work', tagline: 'Newer', about: '', integrations: [] } }) });
    await drain(v2.versionId);
    const item = (await reviewQueue(db, 100)).find(i => i.versionId === v2.versionId)!;
    expect(item.pending).toMatchObject({ name: 'Queue Pro', visibility: 'public', tagline: 'Newer' });
    expect(item.live).toEqual({ name: 'Garden', visibility: 'link' });
  });

  it('the Store rollout switch pauses the public catalog and machine routes, and is open without a flags key', async () => {
    const flags = (value: boolean | undefined): ServerFeatureFlags => ({ configured: true, evaluate: async () => value, onFlagChange: () => () => undefined, shutdown: async () => undefined });
    expect(await createStoreSwitch(undefined)()).toBe(true);
    expect(await createStoreSwitch(flags(undefined))()).toBe(false);
    expect(await createStoreSwitch(flags(true))()).toBe(true);
    const app = new Hono();
    const stop = mountMatrixStore(app, { db, platformSecret: 's'.repeat(40), env: {} as NodeJS.ProcessEnv, featureFlags: flags(false) });
    expect((await app.request('/api/store/v2/catalog')).status).toBe(503);
    expect(await (await app.request('/internal/containers/h/store/submissions', { method: 'POST' })).json()).toEqual({ error: 'paused' });
    await stop();
  });

  it('a retried submission with the same requestId returns the version already accepted', async () => {
    const requestId = '9b1f3c2e-4a5d-4e6f-8a7b-1c2d3e4f5a6b';
    const first = await submitStoreVersion(db, artifacts, { ownerId: 'user_retry', handle: 'r', submission: submission('retry', ok, { visibility: 'link', requestId }) });
    const again = await submitStoreVersion(db, artifacts, { ownerId: 'user_retry', handle: 'r', submission: submission('retry', ok, { visibility: 'link', requestId }) });
    expect(again).toEqual(first);
    const count = await db.executor.selectFrom('store_listing_versions').select('id').where('listing_id', '=', first.listingId).execute();
    expect(count).toHaveLength(1);
  });

  it('a submitted update puts its listing first in the creator\'s list (Greptile #4174)', async () => {
    const t = (m: number) => new Date(Date.UTC(2099, 0, 1, 0, m));
    const old = await submitStoreVersion(db, artifacts, { ownerId: 'user_many', handle: 'm', submission: submission('older', ok, { visibility: 'link' }), now: t(1) });
    await drain(old.versionId);
    const newer = await submitStoreVersion(db, artifacts, { ownerId: 'user_many', handle: 'm', submission: submission('newer', ok, { visibility: 'link' }), now: t(2) });
    await drain(newer.versionId);
    await submitStoreVersion(db, artifacts, { ownerId: 'user_many', handle: 'm', submission: submission('older', { ...ok, 'u.txt': 'v2' }, { visibility: 'link' }), now: t(3) });
    expect((await listPublisherListings(db, 'user_many'))[0]!.slug).toBe('older');
  });
});
