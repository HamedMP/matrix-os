import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { StoreCatalogPageSchema, type StoreSubmission } from '../../../packages/contracts/src/store/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { memoryArtifacts, objectStoreArtifacts, type StoreObjectStore } from '../../../packages/platform/src/store/artifact-store.js';
import { runChecksOnce } from '../../../packages/platform/src/store/checks-worker.js';
import { createStoreAdminRoutes, createStoreRoutes } from '../../../packages/platform/src/store/routes.js';
import { decideStoreReview, listPublisherListings, signedArtifactFor, submitStoreVersion } from '../../../packages/platform/src/store/submissions.js';
import { resolveStoreSigner } from '../../../packages/platform/src/store/signing.js';
import { verifySignedArtifact } from '../../../packages/gateway/src/store/artifact-verify.js';
import { StoreSignedArtifactSchema } from '../../../packages/contracts/src/store/index.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/** A fake key in the Anthropic key shape, assembled at runtime so no key-shaped literal is committed. */
const FAKE_KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');
let db: PlatformDB;
const artifacts = memoryArtifacts();

function submission(slug: string, files: Record<string, string>, overrides: Partial<StoreSubmission> = {}): StoreSubmission {
  const bytes = Buffer.from(JSON.stringify({ format: 'matrix-store-artifact/1', files: Object.entries(files).map(([path, text]) => ({ path, base64: Buffer.from(text).toString('base64') })) }));
  return {
    appSlug: slug,
    listing: { name: 'Garden Planner', category: 'home-life', tagline: 'What to plant, water and pick', about: '', integrations: [{ service: 'google_calendar', name: 'Google Calendar', actions: ['list_events'], required: true, withoutIt: '' }] },
    visibility: 'public', autoUpdate: true,
    scrubSummary: { removed: 3, kept: 0, filesChecked: Object.keys(files).length, findingHashes: [] },
    artifact: { sha256: createHash('sha256').update(bytes).digest('hex'), base64: bytes.toString('base64') },
    ...overrides,
  };
}
const goodFiles = { 'index.html': '<html>Garden</html>', 'src/app.ts': 'MatrixOS.integrations.google_calendar.list_events({});' };

beforeAll(async () => { ({ db } = await createTestPlatformDb()); }, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

describe('platform store review pipeline (S-B4, R-RV-1..3)', () => {
  it('a public first publish passes checks, waits for human review, then goes live and is listed', async () => {
    const { versionId, reviewRequired, listingId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_sam', handle: 'sam', submission: submission('garden', goodFiles) });
    expect(reviewRequired).toBe(true);
    expect(await runChecksOnce(db, artifacts)).toBe(versionId);
    let [mine] = await listPublisherListings(db, 'user_sam');
    expect(mine?.latest?.state).toBe('in_review');
    expect(mine?.latest?.checks.length).toBe(6);
    expect(mine?.latest?.checks.every(c => c.status === 'passed')).toBe(true);
    const v = await db.executor.selectFrom('store_listing_versions').select('revision').where('id', '=', versionId).executeTakeFirstOrThrow();
    await expect(decideStoreReview(db, { versionId, baseRevision: v.revision - 1, reviewerId: 'r', decision: 'approved', ruleId: null, message: '' })).rejects.toMatchObject({ code: 'conflict' });
    expect(await decideStoreReview(db, { versionId, baseRevision: v.revision, reviewerId: 'r', decision: 'approved', ruleId: null, message: '' })).toEqual({ state: 'live' });
    await expect(decideStoreReview(db, { versionId, baseRevision: v.revision + 1, reviewerId: 'r', decision: 'rejected', ruleId: null, message: '' })).rejects.toMatchObject({ code: 'conflict' });
    [mine] = await listPublisherListings(db, 'user_sam');
    expect(mine).toMatchObject({ status: 'live', latest: { state: 'live', review: { decision: 'approved' } } });
    const hono = new Hono();
    hono.route('/api/store/v2', createStoreRoutes({ db, sourceKey: () => 't' }));
    const page = StoreCatalogPageSchema.parse(await (await hono.request('/api/store/v2/catalog?category=home-life')).json());
    expect(page.items.map(i => i.id)).toContain(listingId);
  });

  it('checks, approves and delivers a signed artifact from a Node object-store body', async () => {
    let stored: { key: string; bytes: Buffer } | undefined;
    const store: StoreObjectStore = {
      async putObject(key, body) {
        expect(body).toBeInstanceOf(Uint8Array);
        stored = { key, bytes: Buffer.from(body as Uint8Array) };
        return {};
      },
      async getObject(key) {
        if (stored?.key !== key) return { body: null };
        const { bytes } = stored;
        return { body: Readable.from([bytes.subarray(0, 20), bytes.subarray(20)]) };
      },
    };
    const backed = objectStoreArtifacts(store);
    const signer = resolveStoreSigner({ NODE_ENV: 'test' })!;
    const submitted = submission('garden-object-store', goodFiles);
    const { versionId, listingId } = await submitStoreVersion(db, backed, { ownerId: 'user_obj', handle: 'obj', submission: submitted });
    expect(await runChecksOnce(db, backed)).toBe(versionId);
    const version = await db.executor.selectFrom('store_listing_versions').select(['state', 'revision']).where('id', '=', versionId).executeTakeFirstOrThrow();
    expect(version.state).toBe('in_review');
    expect(await decideStoreReview(db, { versionId, baseRevision: version.revision, reviewerId: 'r', decision: 'approved', ruleId: null, message: '' })).toEqual({ state: 'live' });

    const served = StoreSignedArtifactSchema.parse(await signedArtifactFor(db, backed, signer, listingId, 'user_reader'));
    expect(served).toMatchObject({ versionId, artifactSha256: submitted.artifact.sha256, reviewState: 'live' });
    const verified = verifySignedArtifact(served, new Map([[signer.keyId, signer.publicKeyPem]]));
    expect(verified.files).toEqual(Object.entries(goodFiles).map(([path, text]) => ({ path, bytes: Buffer.from(text) })));
  });

  it('a link-only listing with automated checks passing goes live without human review', async () => {
    const { versionId, reviewRequired } = await submitStoreVersion(db, artifacts, { ownerId: 'user_sam', handle: 'sam', submission: submission('notes-two', goodFiles, { visibility: 'link' }) });
    expect(reviewRequired).toBe(false);
    await runChecksOnce(db, artifacts);
    const row = await db.executor.selectFrom('store_listing_versions').select('state').where('id', '=', versionId).executeTakeFirstOrThrow();
    expect(row.state).toBe('live');
  });

  it('a restored secret fails the server rescan and the version is rejected, never live', async () => {
    const { versionId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_eve', handle: 'eve', submission: submission('leaky', { ...goodFiles, 'src/key.ts': `const k = '${FAKE_KEY}';` }) });
    await runChecksOnce(db, artifacts);
    const checks = await db.executor.selectFrom('store_checks').selectAll().where('version_id', '=', versionId).execute();
    expect(checks.find(c => c.check_id === 'secret_rescan')?.status).toBe('failed');
    expect((await db.executor.selectFrom('store_listing_versions').select('state').where('id', '=', versionId).executeTakeFirstOrThrow()).state).toBe('rejected');
  });

  it('code calling an undeclared integration fails the capabilities check', async () => {
    const { versionId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_eve', handle: 'eve', submission: submission('sneaky', { ...goodFiles, 'src/mail.ts': "callIntegration('gmail', 'send_email', {})" }) });
    await runChecksOnce(db, artifacts);
    const check = await db.executor.selectFrom('store_checks').selectAll().where('version_id', '=', versionId).where('check_id', '=', 'capabilities').executeTakeFirstOrThrow();
    expect(check).toMatchObject({ status: 'failed', detail_code: 'undeclared_integration' });
  });

  it('a missing artifact is a failed check, so zero passing checks never moves a version to live', async () => {
    const empty = memoryArtifacts();
    const { versionId } = await submitStoreVersion(db, empty, { ownerId: 'user_eve', handle: 'eve', submission: submission('ghost', goodFiles, { visibility: 'link' }) });
    await runChecksOnce(db, memoryArtifacts());
    expect((await db.executor.selectFrom('store_listing_versions').select('state').where('id', '=', versionId).executeTakeFirstOrThrow()).state).toBe('rejected');
  });

  it('a claimed version is not reclaimed until its lease expires', async () => {
    const { versionId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_ann', handle: 'ann', submission: submission('leased', goodFiles, { visibility: 'link' }) });
    await db.executor.updateTable('store_listing_versions').set({ lease_until: new Date(Date.now() + 60_000).toISOString() }).where('id', '=', versionId).execute();
    expect(await runChecksOnce(db, artifacts)).toBeNull();
    expect(await runChecksOnce(db, artifacts, () => new Date(Date.now() + 3 * 60_000))).toBe(versionId);
  });

  it('a second submission while one is pending is a conflict; a bad sha is refused', async () => {
    await submitStoreVersion(db, artifacts, { ownerId: 'user_bo', handle: 'bo', submission: submission('busy', goodFiles) });
    await expect(submitStoreVersion(db, artifacts, { ownerId: 'user_bo', handle: 'bo', submission: submission('busy', goodFiles) })).rejects.toMatchObject({ code: 'conflict' });
    const bad = submission('badsha', goodFiles);
    await expect(submitStoreVersion(db, artifacts, { ownerId: 'user_bo', handle: 'bo', submission: { ...bad, artifact: { ...bad.artifact, sha256: 'a'.repeat(64) } } })).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('the operator review routes validate ids and bodies', async () => {
    const hono = new Hono();
    hono.route('/admin/store', createStoreAdminRoutes({ db }));
    expect((await hono.request('/admin/store/reviews')).status).toBe(200);
    expect((await hono.request('/admin/store/reviews/not-a-uuid/decision', { method: 'POST', body: '{}' })).status).toBe(400);
  });

  it('a live listing is served signed; the gateway verifier accepts it with the platform key and rejects other keys', async () => {
    const signer = resolveStoreSigner({ NODE_ENV: 'test' })!;
    const { versionId, listingId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_kim', handle: 'kim', submission: submission('signed-app', goodFiles, { visibility: 'link' }) });
    await expect(signedArtifactFor(db, artifacts, signer, listingId, 'user_kim')).rejects.toMatchObject({ code: 'not_found' });
    // Earlier tests leave other versions queued; drain until this one is checked.
    for (let i = 0; i < 10 && (await runChecksOnce(db, artifacts)) !== versionId; i += 1) { /* next queued version */ }
    // Link-only: the publisher's own computer installs it; another account's computer does not.
    await expect(signedArtifactFor(db, artifacts, signer, listingId, 'user_maya')).rejects.toMatchObject({ code: 'not_found' });
    const served = StoreSignedArtifactSchema.parse(await signedArtifactFor(db, artifacts, signer, listingId, 'user_kim'));
    expect(served).toMatchObject({ versionId, reviewState: 'live', signingKeyId: 'dev-ephemeral' });
    const verified = verifySignedArtifact(served, new Map([[signer.keyId, signer.publicKeyPem]]));
    expect(verified.files.map(f => f.path).sort()).toEqual(['index.html', 'src/app.ts']);
    const other = resolveStoreSigner({ NODE_ENV: 'test' })!;
    expect(() => verifySignedArtifact(served, new Map([[signer.keyId, other.publicKeyPem]]))).toThrow();
    expect(resolveStoreSigner({ NODE_ENV: 'production' })).toBeNull();
  });
});
