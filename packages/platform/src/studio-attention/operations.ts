import { appOsFailure, type AppOsCallReply } from '@matrix-os/contracts/app-os';
import type { AttentionItemRef, AttentionListInputSchema, AttentionSetInputSchema } from '@matrix-os/contracts/studio';
import type { z } from 'zod/v4';
import { registerPlatformOperationHandler } from '../public-api/operation-handlers.js';
import type { StudioAttentionRepository } from './repository.js';

type Repo = Pick<StudioAttentionRepository, 'get' | 'list' | 'counts' | 'set' | 'undo'>;

/**
 * `studio.attention.get|list|counts|set|undo`. The platform route has validated the input against the contract and
 * resolved the owner from the session before these run. A refused write or bad cursor is `invalid_request`, a stale
 * undo `conflict`, an unknown or other owner's event `not_found`, and storage failures the generic `unavailable`.
 */
export function createStudioAttentionHandlers(repository: Repo) {
  const guarded = async (what: string, work: () => Promise<AppOsCallReply>): Promise<AppOsCallReply> => {
    try {
      return await work();
    } catch (err: unknown) {
      console.warn(`[studio-attention] ${what} failed`, err instanceof Error ? err.name : 'UnknownError');
      return appOsFailure('unavailable');
    }
  };
  return {
    get: (owner: string, input: { items: AttentionItemRef[] }) =>
      guarded('read', async () => ({ ok: true, result: { states: await repository.get(owner, input.items) } })),
    list: (owner: string, input: z.infer<typeof AttentionListInputSchema>) => guarded('list', async () => {
      const page = await repository.list(owner, input);
      return page.status === 'ok' ? { ok: true, result: { states: page.states, nextCursor: page.nextCursor } } : appOsFailure('invalid_request');
    }),
    counts: (owner: string, _input: Record<string, never>) =>
      guarded('counts', async () => ({ ok: true, result: await repository.counts(owner) })),
    set: (owner: string, input: z.infer<typeof AttentionSetInputSchema>) => guarded('set', async () => {
      const written = await repository.set(owner, input);
      return written.status === 'committed' ? { ok: true, result: { state: written.state, eventId: written.eventId } } : appOsFailure('invalid_request');
    }),
    undo: (owner: string, input: { eventId: string }) => guarded('undo', async () => {
      const undone = await repository.undo(owner, input.eventId);
      if (undone.status === 'committed') return { ok: true, result: { state: undone.state, eventId: undone.eventId } };
      return appOsFailure(undone.status === 'conflict' ? 'conflict' : 'not_found');
    }),
  };
}

/** Called once at platform startup. */
export function registerStudioAttentionOperations(repository: Repo): void {
  const handlers = createStudioAttentionHandlers(repository);
  registerPlatformOperationHandler('studio.attention.get', (owner, input) => handlers.get(owner.clerkUserId, input));
  registerPlatformOperationHandler('studio.attention.list', (owner, input) => handlers.list(owner.clerkUserId, input));
  registerPlatformOperationHandler('studio.attention.counts', (owner, input) => handlers.counts(owner.clerkUserId, input));
  registerPlatformOperationHandler('studio.attention.set', (owner, input) => handlers.set(owner.clerkUserId, input));
  registerPlatformOperationHandler('studio.attention.undo', (owner, input) => handlers.undo(owner.clerkUserId, input));
}
