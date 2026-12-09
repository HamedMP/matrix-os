import { StoreError } from '@matrix-os/contracts/store';
import type { CustomerVpsObjectStore } from '../customer-vps-r2.js';

export interface StoreArtifactStore {
  readonly durable: boolean;
  put(sha256: string, bytes: Uint8Array): Promise<void>;
  get(sha256: string): Promise<Uint8Array | null>;
}

const SHA = /^[a-f0-9]{64}$/;
const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;

/** Artifacts live at `store/v1/<sha256>` in the object store, with 30 s puts and gets. */
export function objectStoreArtifacts(store: CustomerVpsObjectStore): StoreArtifactStore {
  return {
    durable: true,
    async put(sha256, bytes) {
      if (!SHA.test(sha256)) throw new StoreError('invalid_request');
      await store.putObject(`store/v1/${sha256}`, bytes, { signal: AbortSignal.timeout(30_000) });
    },
    async get(sha256) {
      if (!SHA.test(sha256)) throw new StoreError('invalid_request');
      const object = await store.getObject(`store/v1/${sha256}`, { signal: AbortSignal.timeout(30_000) });
      if (!object.body) return null;
      const reader = (object.body as ReadableStream<Uint8Array>).getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.length;
        if (size > MAX_ARTIFACT_BYTES) { await reader.cancel(); throw new StoreError('too_large'); }
        chunks.push(part.value);
      }
      return Buffer.concat(chunks);
    },
  };
}

/**
 * Local development and self-hosted platforms without an object store: a bounded in-memory store
 * (16 artifacts, LRU) that is lost on restart. Never used when NODE_ENV is production.
 */
export function memoryArtifacts(max = 16): StoreArtifactStore {
  const items = new Map<string, Uint8Array>();
  return {
    durable: false,
    async put(sha256, bytes) {
      items.delete(sha256);
      items.set(sha256, bytes);
      while (items.size > max) { const oldest = items.keys().next().value; if (oldest === undefined) break; items.delete(oldest); }
    },
    async get(sha256) { return items.get(sha256) ?? null; },
  };
}

export function resolveStoreArtifacts(objectStore: CustomerVpsObjectStore | undefined, env: { NODE_ENV?: string }): StoreArtifactStore | null {
  if (objectStore) return objectStoreArtifacts(objectStore);
  return env.NODE_ENV === 'production' ? null : memoryArtifacts();
}
