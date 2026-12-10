import type { Kysely } from 'kysely';
import type { AttentionItemRef } from '@matrix-os/contracts/studio';
import type { PlatformDB } from '../db.js';
import { registerStudioAttentionOperations } from './operations.js';
import { createStudioAttentionRepository, type StudioAttentionDatabase, type StudioAttentionRepository } from './repository.js';

/**
 * Attention shelves: serve `studio.attention.*` once the platform database is ready (the `studio-attention`
 * migration scope has run). `onCommitted` is the owner-scoped change publisher; until the platform stream carries
 * `studio.attention.changed`, hosts refetch on focus and after their own writes.
 */
export function startStudioAttention(db: PlatformDB, onCommitted?: (owner: string, item: AttentionItemRef, revision: number) => void): StudioAttentionRepository {
  const repository = createStudioAttentionRepository(db.kysely as unknown as Kysely<StudioAttentionDatabase>, {
    ...(onCommitted ? { onCommitted } : {}),
  });
  registerStudioAttentionOperations(repository);
  return repository;
}

/**
 * Hourly retention sweep for owners who stopped writing (their own writes prune their events). Unref'd; the caller
 * clears it on shutdown before the database closes.
 */
export function startStudioAttentionSweep(repository: Pick<StudioAttentionRepository, 'sweepExpiredEvents'>, everyMs = 60 * 60_000): NodeJS.Timeout {
  const timer = setInterval(() => {
    void repository.sweepExpiredEvents().catch((err: unknown) => {
      console.warn('[studio-attention] undo event sweep failed', err instanceof Error ? err.name : 'UnknownError');
    });
  }, everyMs);
  timer.unref();
  return timer;
}
