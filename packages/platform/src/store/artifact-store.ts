import { Readable } from 'node:stream';
import { STORE_ARTIFACT_JSON_MAX_BYTES, StoreError } from '@matrix-os/contracts/store';
import { sql } from 'kysely';
import type { CustomerVpsObjectStore } from '../customer-vps-r2.js';
import type { PlatformDB } from '../db.js';

export interface StoredArtifact { sha256: string; storedAt: Date | null }

export interface StoreArtifactStore {
  readonly durable: boolean;
  put(sha256: string, bytes: Uint8Array): Promise<void>;
  get(sha256: string): Promise<Uint8Array | null>;
  /**
   * The artifact as a stream, for a download: the caller takes it a chunk at a time, so the whole
   * object is never in memory. Null only when the object does not exist. The signal ends the
   * request for it; the caller cancels the stream it was given. Absent: this store serves no
   * downloads (`unavailable`).
   */
  open?(sha256: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array> | null>;
  /** One page of stored artifacts with when each was last written. Absent: the store cannot be swept. */
  list?(cursor?: string): Promise<{ objects: StoredArtifact[]; nextCursor: string | null }>;
  delete?(sha256: string): Promise<void>;
}

/** What the artifact store needs from the object store; listing and deleting are used by the orphan sweep only. */
export type StoreObjectStore = Omit<CustomerVpsObjectStore, 'getObject'> & {
  getObject(key: string, options?: { signal?: AbortSignal }): Promise<{ body: Readable | ReadableStream | null; contentLength?: number }>;
  listObjects?(prefix: string, options?: { cursor?: string; signal?: AbortSignal }): Promise<{ objects: { key: string; lastModified: Date | null }[]; nextCursor: string | null }>;
  deleteObject?(key: string, options?: { signal?: AbortSignal }): Promise<void>;
};

const SHA = /^[a-f0-9]{64}$/;
const PREFIX = 'store/v1/';

/** S3 and R2 report a missing key as `NoSuchKey` (GetObject) or a 404; everything else may be transient. */
function isObjectMissing(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { name?: unknown; $metadata?: { httpStatusCode?: unknown } };
  return candidate.name === 'NoSuchKey' || candidate.name === 'NotFound' || candidate.$metadata?.httpStatusCode === 404;
}

/**
 * Artifacts live at `store/v1/<sha256>` in the object store, with 30 s puts and gets. `get` is
 * null only when the object does not exist; a timeout or any other failure throws, so it is retried.
 */
export function objectStoreArtifacts(store: StoreObjectStore): StoreArtifactStore {
  const listObjects = store.listObjects?.bind(store);
  const deleteObject = store.deleteObject?.bind(store);
  return {
    durable: true,
    async put(sha256, bytes) {
      if (!SHA.test(sha256)) throw new StoreError('invalid_request');
      await store.putObject(`${PREFIX}${sha256}`, bytes, { signal: AbortSignal.timeout(30_000) });
    },
    async get(sha256) {
      if (!SHA.test(sha256)) throw new StoreError('invalid_request');
      const signal = AbortSignal.timeout(30_000);
      try {
        const { body } = await store.getObject(`${PREFIX}${sha256}`, { signal });
        if (!body) return null;
        return await readArtifactBody(body, signal);
      } catch (error) {
        if (signal.aborted) throw new StoreError('unavailable', error);
        // The object is gone (the SDK throws for it): a definite answer, unlike any other failure.
        if (isObjectMissing(error)) return null;
        throw error;
      }
    },
    async open(sha256, signal = AbortSignal.timeout(30_000)) {
      if (!SHA.test(sha256)) throw new StoreError('invalid_request');
      try {
        const { body } = await store.getObject(`${PREFIX}${sha256}`, { signal });
        if (!body) return null;
        // One chunk buffered ahead at most: the reader's pace is the object store's pace.
        return (body instanceof Readable ? Readable.toWeb(body, { strategy: { highWaterMark: 1 } }) : body) as ReadableStream<Uint8Array>;
      } catch (error) {
        if (signal.aborted) throw new StoreError('unavailable', error);
        if (isObjectMissing(error)) return null;
        throw error;
      }
    },
    ...(listObjects && deleteObject ? {
      async list(cursor?: string) {
        const page = await listObjects(PREFIX, { ...(cursor ? { cursor } : {}), signal: AbortSignal.timeout(10_000) });
        // Only keys this store wrote (`store/v1/<sha256>`); anything else under the prefix is not ours to judge.
        const objects = page.objects.filter(o => o.key.startsWith(PREFIX) && SHA.test(o.key.slice(PREFIX.length)))
          .map(o => ({ sha256: o.key.slice(PREFIX.length), storedAt: o.lastModified }));
        return { objects, nextCursor: page.nextCursor };
      },
      async delete(sha256: string) {
        if (!SHA.test(sha256)) throw new StoreError('invalid_request');
        await deleteObject(`${PREFIX}${sha256}`, { signal: AbortSignal.timeout(30_000) });
      },
    } : {}),
  };
}

/** Reads a whole artifact, at most STORE_ARTIFACT_JSON_MAX_BYTES (`too_large` beyond), until the signal ends it. */
export async function readArtifactBody(body: Readable | ReadableStream, signal: AbortSignal): Promise<Buffer> {
  const stream = body instanceof Readable ? Readable.toWeb(body, { strategy: { highWaterMark: 1 } }) : body;
  const reader = stream.getReader();
  const cancel = () => {
    // Cancel resolves pending reads immediately. The source's cleanup can finish independently.
    void reader.cancel().catch((error: unknown) =>
      console.warn('[store] artifact read cleanup failed', error instanceof Error ? error.name : 'UnknownError'));
  };
  if (signal.aborted) cancel();
  signal.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      signal.throwIfAborted();
      if (part.done) return Buffer.concat(chunks, size);
      size += part.value.byteLength;
      if (size > STORE_ARTIFACT_JSON_MAX_BYTES) {
        cancel();
        throw new StoreError('too_large');
      }
      if (part.value.byteLength !== 0) chunks.push(part.value);
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

/**
 * Local development and self-hosted platforms without an object store: a bounded in-memory store
 * (16 artifacts, LRU) that is lost on restart. Never used when NODE_ENV is production.
 */
export function memoryArtifacts(max = 16, now: () => number = Date.now): StoreArtifactStore {
  const items = new Map<string, { bytes: Uint8Array; storedAt: number }>();
  return {
    durable: false,
    async put(sha256, bytes) {
      items.delete(sha256);
      items.set(sha256, { bytes, storedAt: now() });
      while (items.size > max) { const oldest = items.keys().next().value; if (oldest === undefined) break; items.delete(oldest); }
    },
    async get(sha256) { return items.get(sha256)?.bytes ?? null; },
    async open(sha256) {
      const bytes = items.get(sha256)?.bytes;
      if (!bytes) return null;
      let offset = 0;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset >= bytes.length) { controller.close(); return; }
          controller.enqueue(bytes.subarray(offset, offset += 64 * 1024));
        },
      }, { highWaterMark: 0 });
    },
    async list() { return { objects: [...items].map(([sha256, item]) => ({ sha256, storedAt: new Date(item.storedAt) })), nextCursor: null }; },
    async delete(sha256) { items.delete(sha256); },
  };
}

export function resolveStoreArtifacts(objectStore: StoreObjectStore | undefined, env: { NODE_ENV?: string }): StoreArtifactStore | null {
  if (objectStore) return objectStoreArtifacts(objectStore);
  return env.NODE_ENV === 'production' ? null : memoryArtifacts();
}

/** Claim a digest for the lifetime of the caller's transaction, without waiting on object I/O. */
export async function tryLockStoreArtifact(trx: PlatformDB, sha256: string): Promise<boolean> {
  const result = await sql<{ locked: boolean }>`SELECT pg_try_advisory_xact_lock(hashtextextended(${`matrix-store-artifact:${sha256}`}, 0)) AS locked`.execute(trx.executor);
  return result.rows[0]?.locked === true;
}

/** Leave recent unreferenced uploads a day before reclaiming them. */
export const ORPHAN_ARTIFACT_AGE_MS = 24 * 60 * 60_000;

/**
 * Removes stored artifacts that no `store_listing_versions.artifact_sha256` refers to and that
 * were written more than 24 hours ago: uploads whose submission then lost a race or failed.
 * - Reference-aware: a version in any state (rejected and withdrawn included) keeps its object.
 * - An object whose age is unknown, or younger than 24 hours, is never deleted.
 * - Bounded: one page of the store per run (at most 500 objects) and at most `maxDeletes`
 *   deletions; `nextCursor` is where the next run continues (null: start over).
 * The batch reference read is a filter. Each deletion rechecks under the same digest lock that
 * submissions hold from upload through commit.
 */
export async function sweepOrphanArtifacts(db: PlatformDB, artifacts: StoreArtifactStore, options: { now?: () => number; cursor?: string | null; maxDeletes?: number } = {}): Promise<{ deleted: number; nextCursor: string | null }> {
  const deleteArtifact = artifacts.delete?.bind(artifacts);
  if (!artifacts.list || !deleteArtifact) return { deleted: 0, nextCursor: null };
  const cutoff = (options.now ?? Date.now)() - ORPHAN_ARTIFACT_AGE_MS;
  const maxDeletes = options.maxDeletes ?? 100;
  const page = await artifacts.list(options.cursor ?? undefined);
  const old = page.objects.filter(o => o.storedAt !== null && o.storedAt.getTime() < cutoff);
  if (old.length === 0) return { deleted: 0, nextCursor: page.nextCursor };
  const referenced = new Set((await db.executor.selectFrom('store_listing_versions').select('artifact_sha256').distinct()
    .where('artifact_sha256', 'in', old.map(o => o.sha256)).execute()).map(row => row.artifact_sha256));
  let deleted = 0;
  for (const object of old) {
    if (referenced.has(object.sha256)) continue;
    // More orphans than one run deletes: the same page is read again next time.
    if (deleted >= maxDeletes) return { deleted, nextCursor: options.cursor ?? null };
    const removed = await db.transaction(async trx => {
      if (!await tryLockStoreArtifact(trx, object.sha256)) return false;
      const reference = await trx.executor.selectFrom('store_listing_versions').select('id')
        .where('artifact_sha256', '=', object.sha256).limit(1).executeTakeFirst();
      if (reference) return false;
      await deleteArtifact(object.sha256);
      return true;
    });
    if (removed) deleted += 1;
  }
  return { deleted, nextCursor: page.nextCursor };
}
