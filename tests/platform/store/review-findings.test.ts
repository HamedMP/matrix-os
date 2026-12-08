import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { STORE_ARTIFACT_JSON_MAX_BYTES, scanDeterministicSecrets, StoreSearchPageSchema, type StoreSubmission } from '../../../packages/contracts/src/store/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { memoryArtifacts, objectStoreArtifacts, sweepOrphanArtifacts } from '../../../packages/platform/src/store/artifact-store.js';
import { createStoreChecksWorker, runChecksOnce, runStoreChecks } from '../../../packages/platform/src/store/checks-worker.js';
import { createStoreRoutes } from '../../../packages/platform/src/store/routes.js';
import { decideStoreReview, listPublisherListings, reviewQueue, signedArtifactFor, submitStoreVersion } from '../../../packages/platform/src/store/submissions.js';
import { resolveStoreSigner } from '../../../packages/platform/src/store/signing.js';
import { bootstrapPlatformOrganizationDatabase } from '../../../packages/platform/src/organizations/database.js';
import { sql } from 'kysely';
import { createStoreSwitch, mountMatrixStore } from '../../../packages/platform/src/store/mount.js';
import type { ServerFeatureFlags } from '../../../packages/platform/src/feature-flags/server-flags.js';
import { eraseOwnerPlatformData } from '../../../packages/platform/src/account-deletion/cleanup-data.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/** A fake private-key header assembled at runtime so no key-shaped literal is committed. */
const PEM_HEADER = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
let db: PlatformDB;
const testSigner = resolveStoreSigner({ NODE_ENV: 'test' })!;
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
async function drain(versionId: string) { for (let i = 0; i < 20 && (await runChecksOnce(db, artifacts, testSigner)) !== versionId; i += 1) { /* next queued */ } }
async function state(versionId: string) { return (await db.executor.selectFrom('store_listing_versions').select('state').where('id', '=', versionId).executeTakeFirstOrThrow()).state; }

beforeAll(async () => { ({ db } = await createTestPlatformDb({ serializeTransactions: true })); }, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

describe('Codex round 5', () => {
  it('records no promise of automatic updates, whatever the computer sent (P2)', async () => {
    // Nothing delivers updates automatically yet. A version on record as opted in would start
    // receiving them the day delivery ships, without its publisher ever having had the choice.
    const { versionId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_auto', handle: 'auto', submission: submission('auto-update', ok, { autoUpdate: true }) });
    const stored = await db.executor.selectFrom('store_listing_versions').select('auto_update').where('id', '=', versionId).executeTakeFirstOrThrow();
    expect(stored.auto_update).toBe(false);
  });
});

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
    await expect(decideStoreReview(db, { versionId: v2.versionId, baseRevision: rev, reviewerId: 'r', signer: testSigner, decision: 'approved', ruleId: null, message: '' })).rejects.toMatchObject({ code: 'conflict' });
    expect((await db.executor.selectFrom('store_listings').select('status').where('id', '=', v1.listingId).executeTakeFirstOrThrow()).status).toBe('removed');
  });

  it('erasure releases private artifact bytes and preserves public and shared objects', async () => {
    const past = Date.now() - 25 * 60 * 60_000;
    const store = memoryArtifacts(8, () => past);
    const submit = async (ownerId: string, slug: string, visibility: StoreSubmission['visibility'], contents: string) => {
      const body = submission(slug, { 'index.html': contents }, { visibility });
      const result = await submitStoreVersion(db, store, {
        ownerId, handle: 'erasure', submission: body, now: new Date(past),
      });
      return { ...result, sha: body.artifact.sha256 };
    };
    const publicVersion = await submit('user_erase_artifacts', 'mixed', 'public', 'Public release');
    expect(await runChecksOnce(db, store, testSigner)).toBe(publicVersion.versionId);
    const { revision } = await db.executor.selectFrom('store_listing_versions').select('revision').where('id', '=', publicVersion.versionId).executeTakeFirstOrThrow();
    await decideStoreReview(db, { versionId: publicVersion.versionId, baseRevision: revision, reviewerId: 'r', signer: testSigner, decision: 'approved', ruleId: null, message: '' });
    const privateUpdate = await submit('user_erase_artifacts', 'mixed', 'link', 'Private update');
    const privateListing = await submit('user_erase_artifacts', 'private', 'link', 'Private listing');
    const shared = await submit('user_erase_artifacts', 'shared-bytes', 'link', 'Duplicate content');
    await submit('user_retain_artifact', 'shares-bytes', 'link', 'Duplicate content');

    await eraseOwnerPlatformData(db, 'user_erase_artifacts');
    const reference = async (id: string) => (await db.executor.selectFrom('store_listing_versions')
      .select(['artifact_sha256', 'state']).where('id', '=', id).executeTakeFirstOrThrow());
    for (const { versionId } of [privateUpdate, privateListing, shared]) {
      expect(await reference(versionId)).toEqual({ artifact_sha256: null, state: 'withdrawn' });
    }
    expect(await reference(publicVersion.versionId)).toEqual({ artifact_sha256: publicVersion.sha, state: 'live' });

    expect(await sweepOrphanArtifacts(db, store)).toEqual({ deleted: 2, nextCursor: null });
    await expect(store.get(privateUpdate.sha)).resolves.toBeNull();
    await expect(store.get(privateListing.sha)).resolves.toBeNull();
    await expect(store.get(publicVersion.sha)).resolves.not.toBeNull();
    await expect(store.get(shared.sha)).resolves.not.toBeNull();
    // Resolve the other owner's pending submission before later tests drain the shared queue.
    await runChecksOnce(db, store, testSigner);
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
    const stop = mountMatrixStore(app, { db, platformSecret: 's'.repeat(40), env: {} as NodeJS.ProcessEnv, signer: testSigner, featureFlags: flags(false) });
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

describe('server rescan and binary files (Codex P0)', () => {
  /** A fake key in the Anthropic key shape, assembled at runtime so no key-shaped literal is committed. */
  const FAKE_KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');
  const text = (path: string, value: string) => ({ path, bytes: Buffer.from(value) });
  const sqlite = { path: 'data.sqlite', bytes: Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.from(FAKE_KEY)]) };

  it('reports how many binary files it did not scan instead of counting them as checked', () => {
    const rows = runStoreChecks([text('index.html', '<html>Garden</html>'), sqlite], [], 100);
    expect(rows.find(r => r.checkId === 'secret_rescan')).toEqual({ checkId: 'secret_rescan', status: 'passed', detail: '1_text_files_1_binary_not_scanned' });
  });

  it('blocks a saved OAuth token that overlaps a generic token assignment', () => {
    const savedToken = JSON.stringify({ access_token: 'abcdefghijklmnopqrstuvwxyz'.slice(0, 24) });
    const files = [text('index.html', '<html>Garden</html>'), text('session.json', savedToken)];
    const rows = runStoreChecks(files, [], Buffer.byteLength(savedToken));
    expect(rows.find(r => r.checkId === 'secret_rescan')).toMatchObject({ status: 'failed', detail: 'high_confidence_secret' });
    expect(scanDeterministicSecrets(savedToken)).toMatchObject([{ ruleId: 'credential.oauth', confidence: 'high' }]);
  });

  it('still fails on a secret in a text file next to a binary one', () => {
    const rows = runStoreChecks([text('index.html', '<html>Garden</html>'), text('src/key.ts', `const k = '${FAKE_KEY}';`), sqlite], [], 100);
    expect(rows.find(r => r.checkId === 'secret_rescan')).toMatchObject({ status: 'failed', detail: 'high_confidence_secret' });
  });
});

/** Codex P1: a version the computer's verifier would refuse never passes the platform's checks. */
describe('platform checks accept only what a computer installs (Codex P1)', () => {
  const file = (path: string, value: string) => ({ path, bytes: Buffer.from(value) });
  const check = (files: { path: string; bytes: Buffer }[], id: string) => runStoreChecks(files, [], 100).find(r => r.checkId === id);
  const vite = (build?: unknown) => file('matrix.json', JSON.stringify({ runtime: 'vite', ...(build === undefined ? {} : { build }) }));

  it('a vite app with only a root index.html and no build section fails the manifest check', () => {
    expect(check([file('index.html', '<html>src</html>'), vite()], 'manifest')).toEqual({ checkId: 'manifest', status: 'failed', detail: 'invalid_build' });
    expect(check([file('index.html', '<html>src</html>'), vite({ command: 'vite build', output: 'dist' })], 'manifest')).toEqual({ checkId: 'manifest', status: 'failed', detail: 'missing_built_entry' });
    expect(check([file('index.html', '<html>src</html>'), file('dist/index.html', '<html>built</html>'), vite({ command: 'vite build', output: 'dist' })], 'manifest')).toEqual({ checkId: 'manifest', status: 'passed', detail: 'has_entry' });
  });

  it('a static app whose only index.html is under dist fails the manifest check', () => {
    expect(check([file('dist/index.html', '<html>built</html>')], 'manifest')).toEqual({ checkId: 'manifest', status: 'failed', detail: 'missing_index_html' });
  });

  it('dotfiles, a nested manifest and a manifest that is not JSON fail with a clear detail', () => {
    expect(check([file('index.html', 'x'), file('.env', 'A=1')], 'manifest')).toMatchObject({ status: 'failed', detail: 'unsafe_path' });
    expect(check([file('index.html', 'x'), file('extra/matrix.json', '{}')], 'manifest')).toMatchObject({ status: 'failed', detail: 'nested_manifest' });
    expect(check([file('index.html', 'x'), file('matrix.json', '{ not json')], 'manifest')).toMatchObject({ status: 'failed', detail: 'invalid_manifest' });
    expect(check([file('index.html', 'x'), file('matrix.json', JSON.stringify({ runtime: 'node' }))], 'runtime')).toEqual({ checkId: 'runtime', status: 'failed', detail: 'needs_server' });
  });

  it('a vite submission without its built entry is rejected, never live', async () => {
    const { versionId } = await submitStoreVersion(db, artifacts, { ownerId: 'user_vite', handle: 'v', submission: submission('unbuilt', { 'index.html': '<html>src</html>', 'matrix.json': JSON.stringify({ runtime: 'vite' }) }, { visibility: 'link' }) });
    await drain(versionId);
    expect(await state(versionId)).toBe('rejected');
  });
});

/**
 * Codex P1: the object store is written only for a submission that can be accepted, and objects no
 * version refers to are swept, so refused or raced uploads do not pile up.
 */
describe('artifact objects follow accepted submissions (Codex P1)', () => {
  const HOUR = 60 * 60_000;
  function counting() {
    const inner = memoryArtifacts(64);
    const puts: string[] = [];
    return { puts, store: { ...inner, put: async (sha: string, bytes: Uint8Array) => { puts.push(sha); await inner.put(sha, bytes); } } };
  }
  const v2 = (slug: string, overrides: Partial<StoreSubmission> = {}) => submission(slug, { ...ok, 'v2.txt': slug }, { visibility: 'link', ...overrides });

  it('a second submission while one is pending is refused before anything is uploaded', async () => {
    const { store, puts } = counting();
    const first = submission('early-pending', ok, { visibility: 'link' });
    await submitStoreVersion(db, store, { ownerId: 'user_early', handle: 'e', submission: first });
    await expect(submitStoreVersion(db, store, { ownerId: 'user_early', handle: 'e', submission: v2('early-pending') })).rejects.toMatchObject({ code: 'conflict' });
    expect(puts).toEqual([first.artifact.sha256]);
  });

  it('a retried request, a full version history and a removed listing upload nothing', async () => {
    const { store, puts } = counting();
    const requestId = '7c1f3c2e-4a5d-4e6f-8a7b-1c2d3e4f5a6b';
    const accepted = await submitStoreVersion(db, store, { ownerId: 'user_cap', handle: 'c', submission: submission('early-cap', ok, { visibility: 'link', requestId }) });
    await drain(accepted.versionId);
    expect(puts).toHaveLength(1);
    // The same request again, even with other bytes, is the version already accepted.
    expect(await submitStoreVersion(db, store, { ownerId: 'user_cap', handle: 'c', submission: v2('early-cap', { requestId }) })).toEqual(accepted);
    // 200 versions on record: the listing takes no more.
    await sql`INSERT INTO store_listing_versions (id, listing_id, version, state, submitted_at)
      SELECT 'cap-' || n, ${accepted.listingId}, '0.' || n || '.0', 'rejected', '2020-01-01T00:00:00.000Z' FROM generate_series(1, 199) AS n`.execute(db.executor);
    await expect(submitStoreVersion(db, store, { ownerId: 'user_cap', handle: 'c', submission: v2('early-cap') })).rejects.toMatchObject({ code: 'busy' });
    await db.executor.updateTable('store_listings').set({ status: 'removed' }).where('id', '=', accepted.listingId).execute();
    await expect(submitStoreVersion(db, store, { ownerId: 'user_cap', handle: 'c', submission: v2('early-cap') })).rejects.toMatchObject({ code: 'conflict' });
    expect(puts).toHaveLength(1);
  });

  it('the sweep removes only objects no version refers to that are older than 24 hours', async () => {
    let clock = Date.UTC(2099, 0, 1);
    const store = memoryArtifacts(64, () => clock);
    const kept = submission('sweep-kept', ok, { visibility: 'link' });
    await submitStoreVersion(db, store, { ownerId: 'user_sweep', handle: 's', submission: kept });
    const orphan = 'a'.repeat(64), recent = 'b'.repeat(64);
    await store.put(orphan, Buffer.from('lost a race'));
    clock += 25 * HOUR;
    await store.put(recent, Buffer.from('upload in flight'));
    expect(await sweepOrphanArtifacts(db, store, { now: () => clock })).toMatchObject({ deleted: 1 });
    expect(await store.get(orphan)).toBeNull();
    expect(await store.get(recent)).not.toBeNull();
    // Referenced by a version, however old: kept.
    expect(await store.get(kept.artifact.sha256)).not.toBeNull();
    // A run is bounded: it deletes at most `maxDeletes` and reports where to continue.
    for (let i = 0; i < 5; i += 1) await store.put(`${i}`.repeat(64), Buffer.from(`old ${i}`));
    clock += 25 * HOUR;
    const bounded = await sweepOrphanArtifacts(db, store, { now: () => clock, maxDeletes: 2 });
    expect(bounded.deleted).toBe(2);
    expect((await store.list!()).objects.map(o => o.sha256)).toContain(kept.artifact.sha256);
  });

  it('the checks worker runs the sweep on its own schedule and stops with it', async () => {
    let clock = Date.UTC(2099, 1, 1);
    const store = memoryArtifacts(64, () => clock);
    const orphan = 'c'.repeat(64);
    await store.put(orphan, Buffer.from('never referenced'));
    clock += 25 * HOUR;
    const worker = createStoreChecksWorker({ db, artifacts: store, signer: testSigner, intervalMs: 5, now: () => clock });
    for (let i = 0; i < 200 && await store.get(orphan); i += 1) await new Promise(r => setTimeout(r, 10));
    await worker.stop();
    expect(await store.get(orphan)).toBeNull();
    // Stopped: nothing is swept afterwards.
    await store.put(orphan, Buffer.from('again'));
    clock += 25 * HOUR;
    await new Promise(r => setTimeout(r, 40));
    expect(await store.get(orphan)).not.toBeNull();
  });

  it('a store that cannot list objects is left alone', async () => {
    const { list: _list, ...plain } = memoryArtifacts(4);
    expect(await sweepOrphanArtifacts(db, plain)).toEqual({ deleted: 0, nextCursor: null });
  });
});

/**
 * Codex P1: a checks worker whose lease expired (a long pause, a slow object store) must not write
 * over the worker that took the version after it. Each claim is fenced by the version's revision.
 */
describe('a checks worker that lost its claim writes nothing (Codex P1)', () => {
  const T0 = Date.UTC(2099, 5, 1);
  /** An object store whose read waits until released, so two workers can hold the same version. */
  function slowStore(result: Uint8Array | null) {
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const reading = new Promise<void>(r => { entered = r; });
    return { store: { durable: false, put: async () => undefined, get: async () => { entered(); await gate; return result; } }, release, reading };
  }
  const checksOf = (versionId: string) => db.executor.selectFrom('store_checks').select(['check_id', 'status', 'detail_code']).where('version_id', '=', versionId).orderBy('check_id').execute();
  async function queued(slug: string) {
    for (let i = 0; i < 50 && await runChecksOnce(db, artifacts, testSigner); i += 1) { /* earlier tests' versions */ }
    const sub = submission(slug, ok, { visibility: 'link' });
    const { versionId } = await submitStoreVersion(db, artifacts, { ownerId: `user_${slug}`, handle: slug, submission: sub });
    return { versionId, bytes: Buffer.from(sub.artifact.base64, 'base64') };
  }

  it('a worker that resumes after another one finished leaves that result untouched', async () => {
    const { versionId } = await queued('fence-done');
    // The first worker reads an object store that has lost the artifact, and stalls past its lease.
    const stale = slowStore(null);
    const first = runChecksOnce(db, stale.store, testSigner, () => new Date(T0));
    await stale.reading;
    expect(await runChecksOnce(db, artifacts, testSigner, () => new Date(T0 + 3 * 60_000))).toBe(versionId);
    expect(await state(versionId)).toBe('live');
    const finished = await checksOf(versionId);
    expect(finished).toHaveLength(9);
    stale.release();
    expect(await first).toBeNull();
    expect(await state(versionId)).toBe('live');
    expect(await checksOf(versionId)).toEqual(finished);
  });

  it('a worker whose lease was taken over writes nothing while the new holder is still working', async () => {
    const { versionId, bytes } = await queued('fence-running');
    const stale = slowStore(null);
    const first = runChecksOnce(db, stale.store, testSigner, () => new Date(T0));
    await stale.reading;
    const holder = slowStore(bytes);
    const second = runChecksOnce(db, holder.store, testSigner, () => new Date(T0 + 3 * 60_000));
    await holder.reading;
    stale.release();
    expect(await first).toBeNull();
    expect(await state(versionId)).toBe('checks');
    expect(await checksOf(versionId)).toEqual([]);
    holder.release();
    expect(await second).toBe(versionId);
    expect(await state(versionId)).toBe('live');
    expect((await checksOf(versionId)).every(c => c.status === 'passed')).toBe(true);
  });
});

/**
 * Codex P0: an artifact is the app itself. Who may download it follows the listing's visibility:
 * public for anyone, link for the publisher only (no share-token flow yet), org for current members.
 */
describe('store artifact entitlement (Codex P0)', () => {
  const NOW = '2026-12-08T03:00:00.000Z';
  const signer = resolveStoreSigner({ NODE_ENV: 'test' })!;
  const bytes = Buffer.from(JSON.stringify({ format: 'matrix-store-artifact/1', files: [{ path: 'index.html', base64: Buffer.from('<html>private</html>').toString('base64') }] }));
  const sha = createHash('sha256').update(bytes).digest('hex');
  async function listing(id: string, visibility: 'public' | 'org' | 'link', orgId: string | null = null) {
    await db.executor.insertInto('store_publishers').values({ id: 'pub-sam', owner_clerk_id: 'user_sam', display_name: 'Sam', kind: 'person', org_id: null, created_at: NOW }).onConflict(oc => oc.column('id').doNothing()).execute();
    await db.executor.insertInto('store_listings').values({ id, publisher_id: 'pub-sam', slug: id, name: id, tagline: 't', description: 'd', category: 'work', icon: '{"type":"system","slug":"app"}', accent: null, works_with: '[]', highlights: '[]', visibility, status: 'live', live_version_id: `${id}@1`, org_id: orgId, link_token_hash: null, published_at: NOW, created_at: NOW, updated_at: NOW }).execute();
    await db.executor.insertInto('store_listing_versions').values({ id: `${id}@1`, listing_id: id, version: '1.0.0', manifest: '{}', capabilities: '[]', state: 'live', submitted_at: NOW, decided_at: NOW, min_matrix_version: null, artifact_sha256: sha, artifact_bytes: bytes.length, signature: null, signing_key_id: null, scrub_summary: null, release_notes: null }).execute();
  }
  const download = (listingId: string, userId: string) => signedArtifactFor(db, artifacts, signer, listingId, userId);

  beforeAll(async () => {
    await artifacts.put(sha, bytes);
    await bootstrapPlatformOrganizationDatabase(db.kysely as never);
    await sql`INSERT INTO organizations (organization_id, name, slug, ai_submission, lifecycle, source_updated_at) VALUES ('org_acme', 'Acme Studio', 'acme', 'members', 'active', now())`.execute(db.executor);
    for (const [actor, membership] of [['user_maya', 'active'], ['user_left', 'removed']]) {
      await sql`INSERT INTO organization_memberships (organization_id, actor_id, membership_id, role, state, membership_epoch, source_updated_at) VALUES ('org_acme', ${actor}, ${`m_${actor}`}, 'org:member', ${membership}, 1, now())`.execute(db.executor);
    }
  });

  it('a public listing is served to any computer', async () => {
    await listing('open-app', 'public');
    await expect(download('open-app', 'user_stranger')).resolves.toMatchObject({ listingId: 'open-app', artifactSha256: sha });
  });

  it('a link-only listing is served to its publisher and to nobody who merely knows its id', async () => {
    await listing('link-app', 'link');
    await expect(download('link-app', 'user_sam')).resolves.toMatchObject({ listingId: 'link-app' });
    await expect(download('link-app', 'user_stranger')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('a public listing switched to link stops being served to others', async () => {
    await listing('was-public', 'public');
    await expect(download('was-public', 'user_stranger')).resolves.toMatchObject({ listingId: 'was-public' });
    await db.executor.updateTable('store_listings').set({ visibility: 'link' }).where('id', '=', 'was-public').execute();
    await expect(download('was-public', 'user_stranger')).rejects.toMatchObject({ code: 'not_found' });
    await expect(download('was-public', 'user_sam')).resolves.toMatchObject({ listingId: 'was-public' });
  });

  it('an org listing is served to current members of its org only', async () => {
    await listing('org-app', 'org', 'org_acme');
    await expect(download('org-app', 'user_maya')).resolves.toMatchObject({ listingId: 'org-app' });
    await expect(download('org-app', 'user_sam')).resolves.toMatchObject({ listingId: 'org-app' });
    await expect(download('org-app', 'user_left')).rejects.toMatchObject({ code: 'not_found' });
    await expect(download('org-app', 'user_stranger')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('an org listing with no org on record is served to its publisher only', async () => {
    await listing('org-orphan', 'org', null);
    await expect(download('org-orphan', 'user_maya')).rejects.toMatchObject({ code: 'not_found' });
    await expect(download('org-orphan', 'user_sam')).resolves.toMatchObject({ listingId: 'org-orphan' });
  });
});

describe('object store artifact reads', () => {
  const sha = 'a'.repeat(64);
  const bytes = Buffer.from('artifact contents');
  const getFrom = (body: Readable | ReadableStream<Uint8Array>) => objectStoreArtifacts({
    putObject: async () => ({}),
    getObject: async () => ({ body }),
  }).get(sha);

  it('reads a Node Readable through the adapter', async () => {
    await expect(getFrom(Readable.from([bytes.subarray(0, 5), bytes.subarray(5)]))).resolves.toEqual(bytes);
  });

  it('still reads Web streams', async () => {
    await expect(getFrom(new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } }))).resolves.toEqual(bytes);
  });

  it('stops a Node stream when its chunks exceed the byte cap', async () => {
    const body = Readable.from([Buffer.alloc(STORE_ARTIFACT_JSON_MAX_BYTES), bytes]);
    await expect(getFrom(body)).rejects.toMatchObject({ code: 'too_large' });
    expect(body.destroyed).toBe(true);
  });

  it.each(['node', 'web'])('aborts a stalled %s body after headers arrive', async kind => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const body = new Readable({ read() { /* awaiting the next chunk */ } });
    const cancel = vi.fn();
    const web = new ReadableStream<Uint8Array>({ cancel });
    try {
      const pending = expect(getFrom(kind === 'node' ? body : web)).rejects.toMatchObject({ code: 'unavailable' });
      const abort = new Promise<void>(resolve => setImmediate(() => { deadline.abort(); resolve(); }));
      await Promise.all([pending, abort]);
      if (kind === 'node') expect(body.destroyed).toBe(true);
      else expect(cancel).toHaveBeenCalledOnce();
    } finally {
      timeout.mockRestore();
    }
  });
});

describe('required automated Store checks', () => {
  const check = (path: string, text: string) => runStoreChecks([
    { path: 'index.html', bytes: Buffer.from('<html>Local app</html>') },
    { path, bytes: Buffer.from(text) },
  ], [], text.length).find(row => row.checkId === 'external_resources');

  it.each([
    ['script.html', '<script src="https://cdn.example.com/app.js"></script>'],
    ['style.html', "<link rel='stylesheet' href='https://cdn.example.com/app.css'>"],
    ['image.html', '<img src=http://cdn.example.com/image.png>'],
    ['frame.html', '<iframe src="//cdn.example.com/frame.html"></iframe>'],
    ['app.css', '@import "https://cdn.example.com/font.css";'],
    ['app.js', 'await fetch(`https://api.example.com/events`);'],
  ])('fails CSP-blocked external resources in %s', (path, text) => {
    expect(check(path, text)).toMatchObject({ status: 'failed', detail: 'external_resource' });
  });

  it.each([
    ['app.js', 'fetch("/local.json"); window.MatrixOS.proxyFetch("https://api.example.com/events");'],
    ['page.html', '<img src="local.png"><a href="https://example.com/">Help</a>'],
    ['README.md', 'For example: fetch("https://api.example.com/events");'],
  ])('allows local assets, bridge calls and examples in %s', (path, text) => {
    expect(check(path, text)).toMatchObject({ status: 'passed' });
  });

  it('fails a declared action the app does not use alongside one it uses', () => {
    const bytes = Buffer.from("MatrixOS.integrations.google_calendar.list_events({});");
    const rows = runStoreChecks([{ path: 'app.js', bytes }], [{ id: 'google_calendar', actions: ['list_events', 'create_event'] }], bytes.length);
    expect(rows.find(row => row.checkId === 'capabilities')).toMatchObject({ status: 'failed', detail: 'unused_declared_integration' });
  });

  it.each([
    ['hex and Unicode escapes', 'const label = "' + (String.raw`\x61\u0062`).repeat(40) + '";', 'escaped_javascript'],
    ['Function with decoded text', 'Function(atob("cmV0dXJuIDE="))();', 'decoded_code'],
    ['evaluation of decoded text', 'eval(decodeURIComponent("%31%2b%32"));', 'decoded_code'],
  ])('fails an explicit obfuscation check for %s', (_name, text, detail) => {
    const bytes = Buffer.from(text);
    const checks = runStoreChecks([{ path: 'index.html', bytes: Buffer.from('<p>App</p>') }, { path: 'app.js', bytes }], [], bytes.length);
    expect(checks.find(row => row.checkId === 'obfuscation')).toEqual({ checkId: 'obfuscation', status: 'failed', detail });
  });

  it('accepts a single-line minified module over 128 KiB', () => {
    const rows = Array.from({ length: 4_000 }, (_, i) => `{id:${i},name:"item-${i}",active:true}`);
    const bytes = Buffer.from(`const r=[${rows.join(',')}];export{r as catalog};`);
    expect(bytes.length).toBeGreaterThan(128 * 1024);
    const checks = runStoreChecks([{ path: 'index.html', bytes: Buffer.from('<p>App</p>') }, { path: 'app.js', bytes }], [], bytes.length);
    expect(checks.find(row => row.checkId === 'obfuscation')).toEqual({ checkId: 'obfuscation', status: 'passed', detail: 'none' });
  });

  it('flags high-entropy secrets in key-like assignments at medium confidence', () => {
    const value = 'aZ6bYt7NcDRmQ0v5E+pxK3Ws9qV4Hk2Lo';
    const hex = 'f7d01c86a092e447db199f6668de5eab';
    const text = `const authKey = "${value}";
const key = "${hex}";`;
    expect(scanDeterministicSecrets(text).filter(hit => hit.ruleId === 'secret.high-entropy')).toMatchObject([
      { kind: 'secret', line: 1, confidence: 'medium' },
      { kind: 'secret', line: 2, confidence: 'medium' },
    ]);
    const ordinary = `const key = "${'a'.repeat(36)}";
const integrity = "${value}";`;
    expect(scanDeterministicSecrets(ordinary)).toEqual([]);
  });
});
