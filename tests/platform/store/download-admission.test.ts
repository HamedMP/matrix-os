import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { StoreSignedArtifactSchema, type StoreSubmission } from '../../../packages/contracts/src/store/index.js';
import { insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { buildPlatformSyncVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { memoryArtifacts, type StoreArtifactStore } from '../../../packages/platform/src/store/artifact-store.js';
import { runChecksOnce } from '../../../packages/platform/src/store/checks-worker.js';
import { createStoreMachineRoutes } from '../../../packages/platform/src/store/routes.js';
import { resolveStoreSigner } from '../../../packages/platform/src/store/signing.js';
import { decideStoreReview, submitStoreVersion } from '../../../packages/platform/src/store/submissions.js';
import { createStorePlatformClient } from '../../../packages/gateway/src/store/platform-client.js';
import { keyringFromEnv, verifySignedArtifact } from '../../../packages/gateway/src/store/artifact-verify.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/**
 * Codex round 5, P0-1: an artifact download used to read the whole object, encode it and
 * serialize the answer in memory, for any number of computers at once. A platform instance now
 * holds a small part of each artifact at a time and serves a bounded number of downloads.
 */
describe('store artifact downloads: how much is held, and how many at once', () => {
  let db: PlatformDB;
  let listingId: string;
  let artifactBytes: Buffer;
  const platformSecret = 'download-admission-test-secret'.repeat(2);
  const signer = resolveStoreSigner({ NODE_ENV: 'test' })!;
  const stored = memoryArtifacts(4);
  const machines = {
    ada: { handle: 'ada-download', machineId: '4bad2c15-4f4a-4bfc-9815-e6f039965521', runtimeSlot: 'primary' },
    ben: { handle: 'ben-download', machineId: '4bad2c15-4f4a-4bfc-9815-e6f039965522', runtimeSlot: 'primary' },
  };
  const token = (who: keyof typeof machines) => buildPlatformSyncVerificationToken(machines[who], platformSecret, 1);

  beforeAll(async () => {
    ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
    for (const [name, machine] of Object.entries(machines)) {
      await insertUserMachine(db, { ...machine, clerkUserId: `user_${name}`, status: 'running', provisionedAt: new Date().toISOString() });
    }
    // About 3 MB that does not compress into a few repeated chunks.
    artifactBytes = Buffer.from(JSON.stringify({ format: 'matrix-store-artifact/1', files: [
      { path: 'index.html', base64: Buffer.from('<html>Garden</html>').toString('base64') },
      { path: 'assets/photo.bin', base64: randomBytes(2_250_000).toString('base64') },
    ] }));
    const submission: StoreSubmission = {
      appSlug: 'big-garden', listing: { name: 'Garden', category: 'home-life', tagline: 'Plan', about: '', integrations: [] },
      visibility: 'public', autoUpdate: false, scrubSummary: { removed: 0, kept: 1, filesChecked: 2, findingHashes: [] },
      artifact: { sha256: createHash('sha256').update(artifactBytes).digest('hex'), base64: artifactBytes.toString('base64') },
    };
    const submitted = await submitStoreVersion(db, stored, { ownerId: 'user_publisher', handle: 'publisher', submission });
    listingId = submitted.listingId;
    expect(await runChecksOnce(db, stored, signer)).toBe(submitted.versionId);
    const { revision } = await db.executor.selectFrom('store_listing_versions').select('revision').where('id', '=', submitted.versionId).executeTakeFirstOrThrow();
    expect(await decideStoreReview(db, { versionId: submitted.versionId, baseRevision: revision, reviewerId: 'r', signer, decision: 'approved', ruleId: null, message: '' })).toEqual({ state: 'live' });
  }, 60_000);
  afterAll(async () => { await destroyTestPlatformDb(db); });

  /** The object store as the platform sees it: 64 KB at a time, counting what was taken from it. */
  function countingStore() {
    const stats = { chunks: 0, bytes: 0 };
    const CHUNK = 64 * 1024;
    const read = async (sha256: string) => {
      const bytes = await stored.get(sha256);
      if (!bytes) return null;
      let offset = 0;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset >= bytes.length) { controller.close(); return; }
          const part = bytes.subarray(offset, offset + CHUNK);
          offset += part.length; stats.chunks += 1; stats.bytes += part.length;
          controller.enqueue(part);
        },
      }, { highWaterMark: 0 });
    };
    const store: StoreArtifactStore = {
      durable: false,
      put: (sha256, bytes) => stored.put(sha256, bytes),
      // Reading it whole takes every chunk.
      async get(sha256) {
        const stream = await read(sha256);
        return stream ? new Uint8Array(await new Response(stream).arrayBuffer()) : null;
      },
      open: sha256 => read(sha256),
    };
    return { store, stats };
  }

  function platform(options: { downloads?: { max?: number; timeoutMs?: number } } = {}) {
    const { store, stats } = countingStore();
    const app = new Hono();
    app.route('/internal/containers/:handle/store', createStoreMachineRoutes({ db, platformSecret, artifacts: store, signer, ...options }));
    const download = (who: keyof typeof machines) => app.request(`/internal/containers/${machines[who].handle}/store/listings/${encodeURIComponent(listingId)}/artifact?runtimeSlot=primary`, {
      headers: { authorization: `Bearer ${token(who)}`, accept: 'application/json' },
    });
    return { app, stats, download };
  }

  it('answers before reading the artifact, and holds a small part of it while the computer reads', async () => {
    const { stats, download } = platform();
    const response = await download('ada');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    // Nothing has read the body yet: at most a few chunks left the store, not 3 MB.
    expect(stats.bytes).toBeLessThanOrEqual(4 * 64 * 1024);
    const reader = response.body!.getReader();
    let received = 0;
    let most = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      received += part.value.length;
      // What left the store and has yet to be handed to the computer (base64 is 4/3 the size).
      most = Math.max(most, stats.bytes - Math.floor(received * 3 / 4));
    }
    expect(stats.bytes).toBe(artifactBytes.length);
    expect(most).toBeLessThanOrEqual(4 * 64 * 1024);
  });

  it('a computer still gets the same signed artifact, and it verifies', async () => {
    const { app } = platform();
    const client = createStorePlatformClient({
      url: 'https://platform.example', machine: { ...machines.ada, token: token('ada') },
      fetchImpl: async (target, init) => app.request(new Request(target, init)),
    });
    const signed = StoreSignedArtifactSchema.parse(await client.artifact!(listingId));
    expect(Buffer.from(signed.artifactBase64, 'base64').equals(artifactBytes)).toBe(true);
    const keyring = keyringFromEnv({ MATRIX_STORE_PUBLIC_KEYS: JSON.stringify({ [signer.keyId]: signer.publicKeyPem }) } as NodeJS.ProcessEnv);
    expect(verifySignedArtifact(signed, keyring).files.map(f => f.path)).toEqual(['index.html', 'assets/photo.bin']);
  });

  it('serves two downloads per owner and a bounded number per instance, and frees a place when one ends', async () => {
    const { download } = platform({ downloads: { max: 3 } });
    const first = await download('ada');
    const second = await download('ada');
    expect([first.status, second.status]).toEqual([200, 200]);
    // A third for the same owner waits, whatever room the instance has.
    const third = await download('ada');
    expect(third.status).toBe(429);
    expect(await third.json()).toEqual({ error: 'busy' });
    const other = await download('ben');
    expect(other.status).toBe(200);
    // The instance is full: a short wait, not an outage.
    const refused = await download('ben');
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: 'unavailable' });
    expect(refused.headers.get('retry-after')).toBe('5');

    // A download that finishes frees its place...
    await first.arrayBuffer();
    const afterFinish = await download('ben');
    expect(afterFinish.status).toBe(200);
    // ...and so does one whose computer went away.
    await second.body!.cancel();
    const afterCancel = await download('ada');
    expect(afterCancel.status).toBe(200);
    await Promise.all([other, afterFinish, afterCancel].map(r => r.body!.cancel()));
  });

  it('a download nobody reads is ended at its deadline and frees its place', async () => {
    const { download } = platform({ downloads: { max: 1, timeoutMs: 50 } });
    const abandoned = await download('ada');
    expect(abandoned.status).toBe(200);
    expect((await download('ben')).status).toBe(503);
    await new Promise(resolve => setTimeout(resolve, 120));
    await expect(abandoned.arrayBuffer()).rejects.toBeDefined();
    const next = await download('ben');
    expect(next.status).toBe(200);
    await next.body!.cancel();
  });

  it('a refused download holds no place', async () => {
    const { app, download } = platform({ downloads: { max: 1 } });
    const missing = await app.request(`/internal/containers/${machines.ada.handle}/store/listings/nope:missing/artifact?runtimeSlot=primary`, { headers: { authorization: `Bearer ${token('ada')}` } });
    expect(missing.status).toBe(404);
    const served = await download('ada');
    expect(served.status).toBe(200);
    await served.body!.cancel();
  });
});
