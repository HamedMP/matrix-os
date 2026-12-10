import { createHash, generateKeyPairSync } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { StoreCatalogPageSchema, validateStoreArtifact, type StoreSubmission } from '../../../packages/contracts/src/store/index.js';
import { insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { buildPlatformSyncVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { memoryArtifacts, objectStoreArtifacts, type StoreObjectStore } from '../../../packages/platform/src/store/artifact-store.js';
import { runChecksOnce } from '../../../packages/platform/src/store/checks-worker.js';
import { createStoreAdminRoutes, createStoreMachineRoutes, createStoreRoutes } from '../../../packages/platform/src/store/routes.js';
import { decideStoreReview, listPublisherListings, signedArtifactFor, submitStoreVersion } from '../../../packages/platform/src/store/submissions.js';
import { resolveStoreSigner } from '../../../packages/platform/src/store/signing.js';
import { createStorePlatformClient } from '../../../packages/gateway/src/store/platform-client.js';
import { verifySignedArtifact } from '../../../packages/gateway/src/store/artifact-verify.js';
import { createStoreInstallPlans } from '../../../packages/gateway/src/store/install-plan.js';
import { StoreSignedArtifactSchema } from '../../../packages/contracts/src/store/index.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/** A fake key in the Anthropic key shape, assembled at runtime so no key-shaped literal is committed. */
const FAKE_KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');
let db: PlatformDB;
const testSigner = resolveStoreSigner({ NODE_ENV: 'test' })!;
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
  it('uses the live submission minimum version to block an older computer', async () => {
    const ownerId = 'user_minimum_version';
    const machine = { handle: 'minimum-version', machineId: '4bad2c15-4f4a-4bfc-9815-e6f039965502', runtimeSlot: 'primary' };
    const platformSecret = 'minimum-version-test-secret'.repeat(2);
    await insertUserMachine(db, { ...machine, clerkUserId: ownerId, status: 'running', provisionedAt: new Date().toISOString() });
    const token = buildPlatformSyncVerificationToken(machine, platformSecret, 1);
    const hono = new Hono();
    hono.route('/internal/containers/:handle/store', createStoreMachineRoutes({ db, platformSecret, artifacts, signer: testSigner }));
    hono.route('/api/store/v2', createStoreRoutes({ db, sourceKey: () => 't' }));
    const client = createStorePlatformClient({
      url: 'https://platform.example', machine: { ...machine, token },
      fetchImpl: async (target, init) => hono.request(new Request(target, init)),
    });

    const first = await client.submit!(submission('min-version', goodFiles));
    expect(await runChecksOnce(db, artifacts, testSigner)).toBe(first.versionId);
    const { revision } = await db.executor.selectFrom('store_listing_versions').select('revision').where('id', '=', first.versionId).executeTakeFirstOrThrow();
    await decideStoreReview(db, { versionId: first.versionId, baseRevision: revision, reviewerId: 'r', signer: testSigner, decision: 'approved', ruleId: null, message: '' });
    expect(await client.listing(first.listingId)).not.toHaveProperty('minMatrixVersion');
    expect(await client.artifact!(first.listingId)).not.toHaveProperty('minMatrixVersion');

    const update = submission('min-version', goodFiles, { minMatrixVersion: '2.1.0' });
    await expect(client.submit!({ ...update, minMatrixVersion: 'latest' })).rejects.toMatchObject({ code: 'invalid_request' });
    const second = await client.submit!(update);
    expect(await client.listing(first.listingId)).not.toHaveProperty('minMatrixVersion');
    expect(await runChecksOnce(db, artifacts, testSigner)).toBe(second.versionId);
    const live = (await client.listing(first.listingId))!;
    expect(live).toMatchObject({ version: second.version, minMatrixVersion: '2.1.0' });
    // Codex P1-7: the minimum travels with the release itself, for an update check and with the
    // artifact a computer is about to install over a working version.
    expect(await client.lookup!([first.listingId])).toEqual([{ id: first.listingId, version: second.version, worksWith: live.worksWith, minMatrixVersion: '2.1.0' }]);
    expect(await client.artifact!(first.listingId)).toMatchObject({ versionId: second.versionId, version: second.version, minMatrixVersion: '2.1.0' });
    const plans = createStoreInstallPlans({ computer: { name: 'Test computer', version: '2.0.0' } });
    const plan = plans.create({ ...live, installed: false }, live.minMatrixVersion);
    expect(plan.incompatible).toEqual({ minVersion: '2.1.0', currentVersion: '2.0.0' });
    expect(() => plans.take(plan.planId, plan.planRevision)).toThrow(expect.objectContaining({ code: 'incompatible' }));
  });

  it('a public first publish passes checks, waits for human review, then goes live and is listed', async () => {
    const { versionId, reviewRequired, listingId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_sam', handle: 'sam', submission: submission('garden', goodFiles) });
    expect(reviewRequired).toBe(true);
    expect(await runChecksOnce(db, artifacts, testSigner)).toBe(versionId);
    let [mine] = await listPublisherListings(db, 'user_sam');
    expect(mine?.latest?.state).toBe('in_review');
    expect(mine?.latest?.checks.map(c => c.checkId)).toEqual([
      'capabilities', 'external_resources', 'integrity', 'manifest', 'obfuscation', 'remote_code', 'runtime', 'secret_rescan', 'size',
    ]);
    expect(mine?.latest?.checks).toContainEqual({ checkId: 'integrity', status: 'passed', detail: 'sha_matches' });
    expect(mine?.latest?.checks.every(c => c.status === 'passed')).toBe(true);
    const v = await db.executor.selectFrom('store_listing_versions').select('revision').where('id', '=', versionId).executeTakeFirstOrThrow();
    await expect(decideStoreReview(db, { versionId, baseRevision: v.revision - 1, reviewerId: 'r', signer: testSigner, decision: 'approved', ruleId: null, message: '' })).rejects.toMatchObject({ code: 'conflict' });
    expect(await decideStoreReview(db, { versionId, baseRevision: v.revision, reviewerId: 'r', signer: testSigner, decision: 'approved', ruleId: null, message: '' })).toEqual({ state: 'live' });
    await expect(decideStoreReview(db, { versionId, baseRevision: v.revision + 1, reviewerId: 'r', signer: testSigner, decision: 'rejected', ruleId: null, message: '' })).rejects.toMatchObject({ code: 'conflict' });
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
    expect(await runChecksOnce(db, backed, testSigner)).toBe(versionId);
    const version = await db.executor.selectFrom('store_listing_versions').select(['state', 'revision']).where('id', '=', versionId).executeTakeFirstOrThrow();
    expect(version.state).toBe('in_review');
    expect(await decideStoreReview(db, { versionId, baseRevision: version.revision, reviewerId: 'r', signer: testSigner, decision: 'approved', ruleId: null, message: '' })).toEqual({ state: 'live' });

    const served = StoreSignedArtifactSchema.parse(await signedArtifactFor(db, backed, signer, listingId, 'user_reader'));
    expect(served).toMatchObject({ versionId, artifactSha256: submitted.artifact.sha256, reviewState: 'live' });
    const verified = verifySignedArtifact(served, new Map([[signer.keyId, signer.publicKeyPem]]));
    expect(verified.files).toEqual(Object.entries(goodFiles).map(([path, text]) => ({ path, bytes: Buffer.from(text) })));
  });

  it('a link-only listing with automated checks passing goes live without human review', async () => {
    const { versionId, reviewRequired } = await submitStoreVersion(db, artifacts, { ownerId: 'user_sam', handle: 'sam', submission: submission('notes-two', goodFiles, { visibility: 'link' }) });
    expect(reviewRequired).toBe(false);
    await runChecksOnce(db, artifacts, testSigner);
    const row = await db.executor.selectFrom('store_listing_versions').select('state').where('id', '=', versionId).executeTakeFirstOrThrow();
    expect(row.state).toBe('live');
  });

  it('does not use a valid PEM with the wrong signing algorithm', () => {
    const key = generateKeyPairSync('ed448').privateKey.export({ type: 'pkcs8', format: 'pem' });
    expect(resolveStoreSigner({ NODE_ENV: 'production', STORE_SIGNING_KEY: key.toString(), STORE_SIGNING_KEY_ID: 'test-key' })).toBeNull();
  });

  it('holds a passing link version in review when production has no signer', async () => {
    const signer = resolveStoreSigner({ NODE_ENV: 'production' });
    const { versionId } = await submitStoreVersion(db, artifacts, {
      ownerId: 'user_unsigned', handle: 'unsigned', submission: submission('unsigned-link', goodFiles, { visibility: 'link' }),
    });
    expect(await runChecksOnce(db, artifacts, signer)).toBe(versionId);
    const [mine] = await listPublisherListings(db, 'user_unsigned');
    expect(mine).toMatchObject({ status: 'draft', latest: { state: 'in_review', checks: expect.arrayContaining([
      { checkId: 'signer', status: 'skipped', detail: 'signer_unavailable' },
    ]) } });
  });

  it('refuses operator approval if the signer is unavailable at decision time', async () => {
    const { versionId } = await submitStoreVersion(db, artifacts, {
      ownerId: 'user_review_signer', handle: 'signer', submission: submission('unsigned-public', goodFiles),
    });
    expect(await runChecksOnce(db, artifacts, testSigner)).toBe(versionId);
    const row = () => db.executor.selectFrom('store_listing_versions').select(['state', 'revision']).where('id', '=', versionId).executeTakeFirstOrThrow();
    const decide = async (signer: ReturnType<typeof resolveStoreSigner>) => {
      const hono = new Hono();
      hono.route('/admin/store', createStoreAdminRoutes({ db, signer }));
      return hono.request(`/admin/store/reviews/${versionId}/decision`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'decide', baseRevision: (await row()).revision, decision: 'approved', ruleId: null, message: '' }),
      });
    };
    const refused = await decide(resolveStoreSigner({ NODE_ENV: 'production' }));
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: 'unavailable' });
    expect((await row()).state).toBe('in_review');
    const [mine] = await listPublisherListings(db, 'user_review_signer');
    expect(mine?.latest).toMatchObject({ review: null, checks: expect.arrayContaining([
      { checkId: 'signer', status: 'skipped', detail: 'signer_unavailable' },
    ]) });
    const retried = await decide(resolveStoreSigner({ NODE_ENV: 'test' }));
    expect(await retried.json()).toEqual({ state: 'live' });
    expect((await row()).state).toBe('live');
  });

  it('a restored secret fails the server rescan and the version is rejected, never live', async () => {
    const { versionId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_eve', handle: 'eve', submission: submission('leaky', { ...goodFiles, 'src/key.ts': `const k = '${FAKE_KEY}';` }) });
    await runChecksOnce(db, artifacts, testSigner);
    const checks = await db.executor.selectFrom('store_checks').selectAll().where('version_id', '=', versionId).execute();
    expect(checks.find(c => c.check_id === 'secret_rescan')?.status).toBe('failed');
    expect((await db.executor.selectFrom('store_listing_versions').select('state').where('id', '=', versionId).executeTakeFirstOrThrow()).state).toBe('rejected');
  });

  it('refuses an org-only or link-only submission: nobody but the publisher could install it (Codex P0-4)', async () => {
    const ownerId = 'user_unlisted';
    const machine = { handle: 'unlisted-visibility', machineId: '4bad2c15-4f4a-4bfc-9815-e6f039965503', runtimeSlot: 'primary' };
    const platformSecret = 'unlisted-visibility-test-secret'.repeat(2);
    await insertUserMachine(db, { ...machine, clerkUserId: ownerId, status: 'running', provisionedAt: new Date().toISOString() });
    const stored: string[] = [];
    const memory = memoryArtifacts();
    const counted = { ...memory, put: async (sha256: string, bytes: Uint8Array) => { stored.push(sha256); await memory.put(sha256, bytes); } };
    const hono = new Hono();
    hono.route('/internal/containers/:handle/store', createStoreMachineRoutes({ db, platformSecret, artifacts: counted, signer: testSigner }));
    const client = createStorePlatformClient({
      url: 'https://platform.example', machine: { ...machine, token: buildPlatformSyncVerificationToken(machine, platformSecret, 1) },
      fetchImpl: async (target, init) => hono.request(new Request(target, init)),
    });

    for (const visibility of ['org', 'link'] as const) {
      await expect(client.submit!(submission(`unlisted-${visibility}`, goodFiles, { visibility }))).rejects.toMatchObject({ code: 'invalid_request' });
    }
    expect(stored).toEqual([]);
    expect(await listPublisherListings(db, ownerId)).toEqual([]);

    const listed = submission('listed-public', goodFiles);
    const accepted = await client.submit!(listed);
    expect(accepted).toMatchObject({ version: '1.0.0', reviewRequired: true });
    expect(stored).toEqual([listed.artifact.sha256]);
    expect(await runChecksOnce(db, counted, testSigner)).toBe(accepted.versionId);
  });

  it('an object the store no longer has is a failed integrity check; a transient read failure is retried', async () => {
    const missing = () => Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
    let failure: Error = missing();
    const backed = objectStoreArtifacts({ async putObject() { return {}; }, async getObject() { throw failure; } });
    const { versionId } = await submitStoreVersion(db, backed, { ownerId: 'user_lost', handle: 'lost', submission: submission('lost-object', goodFiles, { visibility: 'link' }) });
    const state = async () => (await db.executor.selectFrom('store_listing_versions').select('state').where('id', '=', versionId).executeTakeFirstOrThrow()).state;

    failure = Object.assign(new Error('socket hang up'), { name: 'ServiceUnavailable', $metadata: { httpStatusCode: 503 } });
    await expect(runChecksOnce(db, backed, testSigner)).rejects.toBe(failure);
    expect(await state()).toBe('checks');
    expect(await db.executor.selectFrom('store_checks').select('check_id').where('version_id', '=', versionId).execute()).toEqual([]);

    failure = missing();
    // The first claim's two-minute lease has run out: the version is claimed again.
    expect(await runChecksOnce(db, backed, testSigner, () => new Date(Date.now() + 10 * 60_000))).toBe(versionId);
    expect(await state()).toBe('rejected');
    const integrity = await db.executor.selectFrom('store_checks').select(['status', 'detail_code']).where('version_id', '=', versionId).where('check_id', '=', 'integrity').executeTakeFirstOrThrow();
    expect(integrity).toEqual({ status: 'failed', detail_code: 'artifact_missing' });
  });

  it('code calling an undeclared integration fails the capabilities check', async () => {
    const { versionId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_eve', handle: 'eve', submission: submission('sneaky', { ...goodFiles, 'src/mail.ts': "callIntegration('gmail', 'send_email', {})" }) });
    await runChecksOnce(db, artifacts, testSigner);
    const check = await db.executor.selectFrom('store_checks').selectAll().where('version_id', '=', versionId).where('check_id', '=', 'capabilities').executeTakeFirstOrThrow();
    expect(check).toMatchObject({ status: 'failed', detail_code: 'undeclared_integration' });
  });

  it('a missing artifact is a failed check, so zero passing checks never moves a version to live', async () => {
    const empty = memoryArtifacts();
    const { versionId } = await submitStoreVersion(db, empty, { ownerId: 'user_ghost', handle: 'ghost', submission: submission('ghost', goodFiles, { visibility: 'link' }) });
    expect(await runChecksOnce(db, memoryArtifacts(), testSigner)).toBe(versionId);
    const [listing] = await listPublisherListings(db, 'user_ghost');
    expect(listing?.latest?.state).toBe('rejected');
    const required = ['capabilities', 'external_resources', 'integrity', 'manifest', 'obfuscation', 'remote_code', 'runtime', 'secret_rescan', 'size'];
    expect(listing?.latest?.checks.map(c => c.checkId)).toEqual(required);
    expect(listing?.latest?.checks.find(c => c.checkId === 'integrity')).toMatchObject({ status: 'failed', detail: 'artifact_missing' });
    expect(listing?.latest?.checks.filter(c => c.checkId !== 'integrity').every(c => c.status === 'skipped')).toBe(true);
  });

  it('requires an integration declared only in the manifest to appear on the listing', async () => {
    const files = { 'index.html': '<p>Calendar app</p>', 'matrix.json': JSON.stringify({ permissions: ['google_calendar.list_events', 'database'] }) };
    const listed = submission('listed-permission', files, { visibility: 'link' });
    const omitted = submission('omitted-permission', files, { visibility: 'link', listing: { ...listed.listing, integrations: [] } });
    for (const [body, expected] of [[listed, 'live'], [omitted, 'rejected']] as const) {
      const { versionId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_manifest_grant', handle: 'calendar', submission: body });
      expect(await runChecksOnce(db, artifacts, testSigner)).toBe(versionId);
      const listing = (await listPublisherListings(db, 'user_manifest_grant')).find(row => row.slug === body.appSlug);
      expect(listing?.latest?.state).toBe(expected);
      expect(listing?.latest?.checks.find(c => c.checkId === 'capabilities')?.status).toBe(expected === 'live' ? 'passed' : 'failed');
    }
  });

  it.each([
    ['valid artifact', Buffer.from(submission('different-bytes', { ...goodFiles, 'extra.txt': 'different' }).artifact.base64, 'base64')],
    ['malformed JSON', Buffer.from('not JSON')],
  ])('rejects mismatched stored bytes before decoding a %s', async (kind, replacement) => {
    const body = submission(kind.replaceAll(' ', '-').toLowerCase(), goodFiles, { visibility: 'link' });
    const store = memoryArtifacts();
    const { listingId, versionId } = await submitStoreVersion(db, store, { ownerId: 'user_integrity', handle: 'integrity', submission: body });
    await store.put(body.artifact.sha256, replacement);

    expect(await runChecksOnce(db, store, testSigner)).toBe(versionId);
    const [listing] = (await listPublisherListings(db, 'user_integrity')).filter(row => row.listingId === listingId);
    expect(listing).toMatchObject({ status: 'draft', latest: { state: 'rejected', checks: expect.arrayContaining([
      { checkId: 'integrity', status: 'failed', detail: 'sha_mismatch' },
    ]) } });
  });

  it('a claimed version is not reclaimed until its lease expires', async () => {
    const { versionId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_ann', handle: 'ann', submission: submission('leased', goodFiles, { visibility: 'link' }) });
    await db.executor.updateTable('store_listing_versions').set({ lease_until: new Date(Date.now() + 60_000).toISOString() }).where('id', '=', versionId).execute();
    expect(await runChecksOnce(db, artifacts, testSigner)).toBeNull();
    expect(await runChecksOnce(db, artifacts, testSigner, () => new Date(Date.now() + 3 * 60_000))).toBe(versionId);
  });

  it('a second submission while one is pending is a conflict; a bad sha is refused', async () => {
    await submitStoreVersion(db, artifacts, { ownerId: 'user_bo', handle: 'bo', submission: submission('busy', goodFiles) });
    await expect(submitStoreVersion(db, artifacts, { ownerId: 'user_bo', handle: 'bo', submission: submission('busy', goodFiles) })).rejects.toMatchObject({ code: 'conflict' });
    const bad = submission('badsha', goodFiles);
    await expect(submitStoreVersion(db, artifacts, { ownerId: 'user_bo', handle: 'bo', submission: { ...bad, artifact: { ...bad.artifact, sha256: 'a'.repeat(64) } } })).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('the operator review routes validate ids and bodies', async () => {
    const hono = new Hono();
    hono.route('/admin/store', createStoreAdminRoutes({ db, signer: testSigner }));
    expect((await hono.request('/admin/store/reviews')).status).toBe(200);
    expect((await hono.request('/admin/store/reviews/not-a-uuid/decision', { method: 'POST', body: '{}' })).status).toBe(400);
  });

  it('a live listing is served signed; the gateway verifier accepts it with the platform key and rejects other keys', async () => {
    const signer = resolveStoreSigner({ NODE_ENV: 'test' })!;
    const { versionId, listingId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_kim', handle: 'kim', submission: submission('signed-app', goodFiles, { visibility: 'link' }) });
    await expect(signedArtifactFor(db, artifacts, signer, listingId, 'user_kim')).rejects.toMatchObject({ code: 'not_found' });
    // Earlier tests leave other versions queued; drain until this one is checked.
    for (let i = 0; i < 10 && (await runChecksOnce(db, artifacts, testSigner)) !== versionId; i += 1) { /* next queued version */ }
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

describe('25 MB Store artifact limits', () => {
  const rawLimit = 25_000_000;
  function filesAtSize(total: number) {
    const files = { 'index.html': '<html>Large app</html>' };
    const entries = Object.entries(files);
    let remaining = total - Buffer.byteLength(files['index.html']);
    while (remaining > 0) {
      const size = Math.min(5_000_000, remaining);
      entries.push([`asset-${entries.length}.bin`, '\0'.repeat(size)]);
      remaining -= size;
    }
    return Object.fromEntries(entries);
  }

  it('rejects one byte over the raw aggregate budget while accepting the exact limit', () => {
    const files = Object.entries(filesAtSize(rawLimit)).map(([path, value]) => ({ path, bytes: Buffer.from(value) }));
    expect(validateStoreArtifact(files)).toMatchObject({ ok: true });
    files.push({ path: 'extra.bin', bytes: Buffer.alloc(1) });
    expect(validateStoreArtifact(files)).toMatchObject({ ok: false, check: 'size', detail: 'too_large' });
  });

  it('submits and downloads an artifact at the raw limit through the real HTTP handlers and client', async () => {
    const ownerId = 'user_large_artifact';
    const machine = { handle: 'large-artifact', machineId: '4bad2c15-4f4a-4bfc-9815-e6f039965501', runtimeSlot: 'primary' };
    const platformSecret = 'store-artifact-size-test-secret'.repeat(2);
    await insertUserMachine(db, { ...machine, clerkUserId: ownerId, status: 'running', provisionedAt: new Date().toISOString() });
    const token = buildPlatformSyncVerificationToken(machine, platformSecret, 1);
    let stored: { key: string; bytes: Uint8Array } | undefined;
    const backed = objectStoreArtifacts({
      async putObject(key, bytes) {
        expect(bytes).toBeInstanceOf(Uint8Array);
        stored = { key, bytes: bytes as Uint8Array };
        return {};
      },
      async getObject(key) {
        return { body: stored?.key === key ? Readable.from([stored.bytes]) : null };
      },
    });
    const hono = new Hono();
    hono.route('/internal/containers/:handle/store', createStoreMachineRoutes({ db, platformSecret, artifacts: backed, signer: testSigner }));
    const client = createStorePlatformClient({
      url: 'https://platform.example', machine: { ...machine, token },
      fetchImpl: async (target, init) => hono.request(new Request(target, init)),
    });
    const submitted = submission('large-artifact', filesAtSize(rawLimit));
    submitted.listing.integrations = [];
    const result = await client.submit!(submitted);
    expect(await runChecksOnce(db, backed, testSigner)).toBe(result.versionId);
    const { revision } = await db.executor.selectFrom('store_listing_versions').select('revision').where('id', '=', result.versionId).executeTakeFirstOrThrow();
    expect(await decideStoreReview(db, { versionId: result.versionId, baseRevision: revision, reviewerId: 'r', signer: testSigner, decision: 'approved', ruleId: null, message: '' })).toEqual({ state: 'live' });
    const delivered = await client.artifact!(result.listingId);
    const verified = verifySignedArtifact(delivered, new Map([[testSigner.keyId, testSigner.publicKeyPem]]));
    expect(verified.files.reduce((size, file) => size + file.bytes.length, 0)).toBe(rawLimit);

    const over = submission('oversize-artifact', filesAtSize(rawLimit + 1));
    await expect(client.submit!(over)).rejects.toMatchObject({ code: 'too_large' });
    expect(stored?.key).toBe(`store/v1/${submitted.artifact.sha256}`);
  });
});
