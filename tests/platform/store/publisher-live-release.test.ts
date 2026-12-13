import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StorePublisherListingSchema } from '../../../packages/contracts/src/store/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { listPublisherListings } from '../../../packages/platform/src/store/submissions.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

let db: PlatformDB;

async function listing(id: string, liveVersionId: string | null) {
  await db.executor.insertInto('store_publishers').values({ id: 'pub-pat', owner_clerk_id: 'user_pat', display_name: 'Pat', kind: 'person', org_id: null, created_at: '2026-10-01T00:00:00.000Z' }).onConflict(oc => oc.column('id').doNothing()).execute();
  await db.executor.insertInto('store_listings').values({ id, publisher_id: 'pub-pat', slug: id.split(':')[1]!, name: 'Garden Planner', tagline: 't', description: 'd', category: 'home-life', icon: '{"type":"system","slug":"app"}', accent: null, works_with: '[]', highlights: '[]', visibility: 'public', status: liveVersionId ? 'live' : 'draft', live_version_id: liveVersionId, org_id: null, link_token_hash: null, published_at: liveVersionId ? '2026-10-02T16:40:00.000Z' : null, created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z' }).execute();
}

async function version(listingId: string, id: string, number: string, state: 'in_review' | 'live' | 'rejected', submittedAt: string, decidedAt: string | null) {
  await db.executor.insertInto('store_listing_versions').values({ id, listing_id: listingId, version: number, manifest: '{}', capabilities: '[]', state, submitted_at: submittedAt, decided_at: decidedAt, min_matrix_version: null, artifact_sha256: null, artifact_bytes: null, signature: null, signing_key_id: null, scrub_summary: null, release_notes: null }).execute();
}

beforeAll(async () => {
  ({ db } = await createTestPlatformDb());
  await listing('pat:garden-planner', 'garden@1');
  await version('pat:garden-planner', 'garden@1', '1.0.0', 'live', '2026-10-02T10:02:00.000Z', '2026-10-02T16:40:00.000Z');
  await version('pat:garden-planner', 'garden@2', '1.1.0', 'rejected', '2026-12-05T09:00:00.000Z', '2026-12-06T11:00:00.000Z');
  await listing('pat:never-live', null);
  await version('pat:never-live', 'never@1', '1.0.0', 'in_review', '2026-12-07T09:00:00.000Z', null);
}, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

// Codex r7 P1-8. Outcome: a publisher sees which version is live and when it was published.
// Fault: the response carried only the newest submission, so with 1.0.0 live and 1.1.0 rejected
// the analytics banner showed 1.1.0 and its rejection date as "Published".
describe('a publisher listing names its live release apart from its latest submission', () => {
  it('returns the release the listing points at, with its publication time', async () => {
    const mine = (await listPublisherListings(db, 'user_pat')).map(l => StorePublisherListingSchema.parse(l));
    expect(mine.find(l => l.listingId === 'pat:garden-planner')).toMatchObject({
      status: 'live',
      live: { versionId: 'garden@1', version: '1.0.0', publishedAt: '2026-10-02T16:40:00.000Z' },
      latest: { versionId: 'garden@2', version: '1.1.0', state: 'rejected', decidedAt: '2026-12-06T11:00:00.000Z' },
    });
  });

  it('has no live release for a listing that was never published', async () => {
    const mine = await listPublisherListings(db, 'user_pat');
    expect(mine.find(l => l.listingId === 'pat:never-live')).toMatchObject({ status: 'draft', live: null, latest: { state: 'in_review' } });
  });
});
