import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatRepository } from '../../../packages/gateway/src/chat/repository.js';
import { LocalChatImportJobs } from '../../../packages/gateway/src/chat/local-import/jobs.js';
import { LocalChatImportPublisher } from '../../../packages/gateway/src/chat/local-import/publication.js';
import { createGoogleModelHistoryStore } from '../../../packages/gateway/src/google-data/runtime/model-history.js';
import { createAuthorityFixture } from '../google-data/fixture-db.js';

/**
 * Moved from tests/gateway/google-data/provenance/model-history.test.ts (spec
 * 2793 §15.1): an imported chat must stay `unknown` for Google-data model
 * history, never `ordinary`, however ordinary its text looks. This now runs
 * through the live local-import publication path instead of the orphan Codex
 * importer it used to exercise. Fault detected: an imported chat classified as
 * ordinary (which would let Google data flow into it without consent checks).
 */
const owner = { type: 'personal' as const, ownerId: 'owner_one' };
const sourceId = '019eb0ae-9a30-7541-bdb8-db4d17e65146';
const raw = [
  { type: 'session_meta', payload: { id: sourceId, timestamp: '2026-09-30T00:00:00Z' } },
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hello' }] } },
  { type: 'response_item', payload: { type: 'message', role: 'assistant', id: 'answer', phase: 'final_answer', content: [{ type: 'output_text', text: 'Ordinary-looking content' }] } },
].map((record) => JSON.stringify(record)).join('\n') + '\n';

function storage() {
  return {
    headObject: vi.fn(async () => ({ exists: false })), listMultipartUploads: vi.fn(async () => []),
    createMultipartUpload: vi.fn(async () => 'upload'), getPresignedPartUrl: vi.fn(async () => 'https://storage.example.test/part'),
    completeMultipartUpload: vi.fn(async () => ({ etag: 'complete' })), abortMultipartUpload: vi.fn(async () => {}),
    deleteObject: vi.fn(async (_key: string) => {}), putObject: vi.fn(async (_key: string, _bytes: Uint8Array, _mime: string) => ({ etag: 'asset' })),
    getPresignedGetUrl: vi.fn(async () => 'https://storage.example.test/original'),
  };
}

describe('imported chats and Google model history', () => {
  let repository: ChatRepository;
  let history: ReturnType<typeof createGoogleModelHistoryStore>;
  beforeEach(async () => {
    const { db } = await createAuthorityFixture();
    const base = new ChatRepository(db.sql);
    await base.bootstrap();
    history = createGoogleModelHistoryStore(base.kysely);
    await history.migrate();
    repository = new ChatRepository(base.kysely, false, undefined, {
      onServerCreatedEmptyChat: (tx, subject, chatId, receipt) => history.recordServerCreatedEmptyChat(tx, subject, chatId, receipt),
    });
  });

  it('keeps an actually published import unknown without scanning its apparently ordinary text', async () => {
    const r2 = storage();
    const jobs = new LocalChatImportJobs({ repository, storage: r2, runtimeOwnerId: owner.ownerId });
    const job = await jobs.begin(owner, { harness: 'codex', sourceId, sourceHash: createHash('sha256').update(raw).digest('hex'), rawSize: Buffer.byteLength(raw), title: 'Imported chat' });
    await jobs.acknowledgePart(owner, job.jobId, { partNumber: 1, etag: 'part', size: Buffer.byteLength(raw) });
    await jobs.completeArchive(owner, job.jobId);
    const publisher = new LocalChatImportPublisher({ repository, storage: r2, runtimeOwnerId: owner.ownerId,
      fetchImpl: vi.fn(async () => new Response(raw)) as unknown as typeof fetch });
    const published = await publisher.publish(owner, job.jobId);
    expect(await history.inspect(owner, published.chatId)).toEqual({ classification: 'unknown' });
    expect((await repository.getDetailPage(owner, published.chatId, { limit: 20 }))?.messages.length).toBeGreaterThan(0);
  });
});
