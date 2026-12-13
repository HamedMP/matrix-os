import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isReservedStoreSlug, type StoreSubmission } from '../../../packages/contracts/src/store/index.js';
import { isReservedAppBridgeIdentity } from '../../../packages/contracts/src/app-gallery-bridge-policy.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { memoryArtifacts } from '../../../packages/platform/src/store/artifact-store.js';
import { runChecksOnce } from '../../../packages/platform/src/store/checks-worker.js';
import { decideStoreReview, listPublisherListings, submitStoreVersion } from '../../../packages/platform/src/store/submissions.js';
import { resolveStoreSigner } from '../../../packages/platform/src/store/signing.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/**
 * Codex round 5, P1-3: a computer never installs a community app under a bundled starter's or a
 * system app's name (installCommunityApp). A listing with such a slug must not reach Live, or
 * every Get of it fails.
 */
let db: PlatformDB;
const signer = resolveStoreSigner({ NODE_ENV: 'test' })!;
const artifacts = memoryArtifacts(16);

function submission(slug: string, visibility: StoreSubmission['visibility'] = 'public'): StoreSubmission {
  const bytes = Buffer.from(JSON.stringify({ format: 'matrix-store-artifact/1', files: [{ path: 'index.html', base64: Buffer.from(`<html>${slug}</html>`).toString('base64') }] }));
  return {
    appSlug: slug, listing: { name: 'Agenda', category: 'work', tagline: 'Plan the day', about: '', integrations: [] },
    visibility, autoUpdate: false, scrubSummary: { removed: 0, kept: 0, filesChecked: 1, findingHashes: [] },
    artifact: { sha256: createHash('sha256').update(bytes).digest('hex'), base64: bytes.toString('base64') },
  };
}
const version = (id: string) => db.executor.selectFrom('store_listing_versions').select(['state', 'revision']).where('id', '=', id).executeTakeFirstOrThrow();
const listing = (id: string) => db.executor.selectFrom('store_listings').select(['status', 'live_version_id']).where('id', '=', id).executeTakeFirstOrThrow();
/** A listing accepted before the rule existed: its slug is changed on record after submission. */
const renameOnRecord = (id: string, slug: string) => db.executor.updateTable('store_listings').set({ slug }).where('id', '=', id).execute();

beforeAll(async () => { ({ db } = await createTestPlatformDb({ serializeTransactions: true })); }, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

describe('store submissions: names a computer refuses to install', () => {
  it('uses one rule for the platform and the installer', () => {
    for (const slug of ['agenda', 'folio', 'app-gallery', 'public']) expect(isReservedStoreSlug(slug)).toBe(true);
    expect(isReservedStoreSlug('garden')).toBe(false);
    // Every name the app bridges reserve is refused at submission.
    for (const slug of ['agenda', 'notes', 'resource-manager']) expect(isReservedAppBridgeIdentity(slug) && isReservedStoreSlug(slug)).toBe(true);
  });

  it('refuses a submission under a bundled starter\'s name and stores nothing', async () => {
    await expect(submitStoreVersion(db, artifacts, { ownerId: 'user_ana', handle: 'ana', submission: submission('agenda') })).rejects.toMatchObject({ code: 'invalid_request' });
    expect(await listPublisherListings(db, 'user_ana')).toEqual([]);
    expect(await db.executor.selectFrom('store_listings').select('id').where('slug', '=', 'agenda').execute()).toEqual([]);
    expect((await artifacts.list!()).objects).toEqual([]);
  });

  it('rejects a version already in checks, with a reason the publisher sees', async () => {
    const submitted = await submitStoreVersion(db, artifacts, { ownerId: 'user_bo', handle: 'bo', submission: submission('daybook', 'link') });
    expect(submitted.reviewRequired).toBe(false);
    await renameOnRecord(submitted.listingId, 'agenda');
    expect(await runChecksOnce(db, artifacts, signer)).toBe(submitted.versionId);
    expect((await version(submitted.versionId)).state).toBe('rejected');
    expect(await listing(submitted.listingId)).toEqual({ status: 'draft', live_version_id: null });
    const [mine] = await listPublisherListings(db, 'user_bo');
    expect(mine?.latest?.checks).toContainEqual({ checkId: 'manifest', status: 'failed', detail: 'reserved_slug' });
  });

  it('does not promote a reviewed version under a reserved name', async () => {
    const submitted = await submitStoreVersion(db, artifacts, { ownerId: 'user_cy', handle: 'cy', submission: submission('planner') });
    expect(await runChecksOnce(db, artifacts, signer)).toBe(submitted.versionId);
    const waiting = await version(submitted.versionId);
    expect(waiting.state).toBe('in_review');
    await renameOnRecord(submitted.listingId, 'notes');
    await expect(decideStoreReview(db, { versionId: submitted.versionId, baseRevision: waiting.revision, reviewerId: 'r', signer, decision: 'approved', ruleId: null, message: '' }))
      .rejects.toMatchObject({ code: 'conflict' });
    expect(await version(submitted.versionId)).toEqual(waiting);
    expect(await listing(submitted.listingId)).toEqual({ status: 'draft', live_version_id: null });
    // The reviewer can still turn it down.
    expect(await decideStoreReview(db, { versionId: submitted.versionId, baseRevision: waiting.revision, reviewerId: 'r', signer, decision: 'rejected', ruleId: 'reserved-name', message: 'Choose another name.' }))
      .toEqual({ state: 'rejected' });
  });
});
