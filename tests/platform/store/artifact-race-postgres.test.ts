import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StoreSubmission } from '@matrix-os/contracts/store';
import { memoryArtifacts, ORPHAN_ARTIFACT_AGE_MS, sweepOrphanArtifacts } from '../../../packages/platform/src/store/artifact-store.js';
import { runChecksOnce } from '../../../packages/platform/src/store/checks-worker.js';
import { resolveStoreSigner } from '../../../packages/platform/src/store/signing.js';
import { submitStoreVersion } from '../../../packages/platform/src/store/submissions.js';
import { createScopedPlatformDbs, freeTierPostgresUrl, type ScopedPlatformDbs } from '../free-tier-postgres-helper.js';

const now = Date.now();
const old = now - ORPHAN_ARTIFACT_AGE_MS - 1000;

function artifact(slug: string): { bytes: Buffer; submission: StoreSubmission } {
  const bytes = Buffer.from(JSON.stringify({
    format: 'matrix-store-artifact/1',
    files: [{ path: 'index.html', base64: Buffer.from(`<html>${slug}</html>`).toString('base64') }],
  }));
  return {
    bytes,
    submission: {
      appSlug: slug, listing: { name: 'Garden', category: 'home-life', tagline: 'Plan', about: '', integrations: [] },
      visibility: 'link', autoUpdate: true, scrubSummary: { removed: 0, kept: 0, filesChecked: 1, findingHashes: [] },
      artifact: { sha256: createHash('sha256').update(bytes).digest('hex'), base64: bytes.toString('base64') },
    },
  };
}

describe.skipIf(!freeTierPostgresUrl)('Store artifact sweep across independent PostgreSQL connections', () => {
  let scoped: ScopedPlatformDbs;
  beforeAll(async () => { scoped = await createScopedPlatformDbs('store_artifacts', 2); }, 60_000);
  afterAll(async () => { await scoped?.close(); });

  it('keeps bytes referenced and activated after the sweep starts deleting the page', async () => {
    const [publisherDb, sweepDb] = scoped.pools;
    const { bytes, submission } = artifact('live-during-sweep');
    const digest = submission.artifact.sha256;
    const unrelated = 'a'.repeat(64);
    const inner = memoryArtifacts(8, () => old);
    await inner.put(unrelated, Buffer.from('unused'));
    await inner.put(digest, bytes);
    const deleting = Promise.withResolvers<void>();
    const continueDelete = Promise.withResolvers<void>();
    const store = { ...inner, delete: async (sha: string) => {
      if (sha === unrelated) {
        deleting.resolve();
        await continueDelete.promise;
      }
      await inner.delete!(sha);
    } };
    const sweep = sweepOrphanArtifacts(sweepDb!, store, { now: () => now });
    try {
      await Promise.race([deleting.promise, sweep]);
      const { versionId } = await submitStoreVersion(publisherDb!, store, { ownerId: 'publisher', handle: 'p', submission });
      expect(await runChecksOnce(publisherDb!, store, resolveStoreSigner({ NODE_ENV: 'test' }))).toBe(versionId);
      await expect(publisherDb!.executor.selectFrom('store_listing_versions').select('state').where('id', '=', versionId).executeTakeFirst()).resolves.toEqual({ state: 'live' });
    } finally {
      continueDelete.resolve();
      await sweep;
    }
    await expect(inner.get(digest)).resolves.toEqual(bytes);
    await expect(inner.get(unrelated)).resolves.toBeNull();
  });

  it('keeps bytes uploaded by a submission that has yet to commit its reference', async () => {
    const [publisherDb, sweepDb] = scoped.pools;
    const { bytes, submission } = artifact('upload-during-sweep');
    const digest = submission.artifact.sha256;
    const inner = memoryArtifacts(8, () => old);
    await inner.put(digest, bytes);
    const listed = Promise.withResolvers<void>();
    const continueList = Promise.withResolvers<void>();
    const uploaded = Promise.withResolvers<void>();
    const continuePut = Promise.withResolvers<void>();
    const store = {
      ...inner,
      list: async () => {
        const page = await inner.list!();
        listed.resolve();
        await continueList.promise;
        return page;
      },
      put: async (sha: string, value: Uint8Array) => {
        await inner.put(sha, value);
        uploaded.resolve();
        await continuePut.promise;
      },
    };
    const sweep = sweepOrphanArtifacts(sweepDb!, store, { now: () => now });
    await Promise.race([listed.promise, sweep]);
    const submit = submitStoreVersion(publisherDb!, store, { ownerId: 'publisher', handle: 'p', submission });
    try {
      await Promise.race([uploaded.promise, submit]);
      continueList.resolve();
      await sweep;
    } finally {
      continueList.resolve();
      continuePut.resolve();
      await submit;
    }
    const { versionId } = await submit;
    await expect(inner.get(digest)).resolves.toEqual(bytes);
    expect(await runChecksOnce(publisherDb!, store, resolveStoreSigner({ NODE_ENV: 'test' }))).toBe(versionId);
    await expect(publisherDb!.executor.selectFrom('store_listing_versions').select('state').where('id', '=', versionId).executeTakeFirst()).resolves.toEqual({ state: 'live' });
  });
});
