import { appOsFailure, type AppOsCallReply } from '@matrix-os/contracts/app-os';
import type { ComputerIdentityNamedSetInput } from '@matrix-os/contracts/studio';
import { registerPlatformOperationHandler } from '../public-api/operation-handlers.js';
import type { ComputerIdentityRepository } from './repository.js';

/** A released client's shape: the same record without the name (WS-15 mixed-release review). */
function withoutName<T extends { name?: unknown }>(value: T): Omit<T, 'name'> {
  const { name: _name, ...rest } = value;
  return rest;
}

/**
 * `computers.identity.list|set` and `computers.identity.named.list|set` (Figma section 89). The platform route has
 * validated the input and resolved the owner from the session before these run. The unnamed pair answers in its
 * released shapes (no name) and leaves names as stored; the named pair carries them. A stale revision is `conflict`, a
 * full store `too_large`; storage failures map to the generic `unavailable` error.
 */
export function createComputerIdentityHandlers(repository: Pick<ComputerIdentityRepository, 'list' | 'set'>) {
  async function list(owner: string, named = false): Promise<AppOsCallReply> {
    try {
      const items = await repository.list(owner);
      return { ok: true, result: { items: named ? items : items.map(withoutName) } };
    } catch (err: unknown) {
      console.warn('[computer-identities] read failed', err instanceof Error ? err.name : 'UnknownError');
      return appOsFailure('unavailable');
    }
  }

  async function set(owner: string, input: ComputerIdentityNamedSetInput, named = false): Promise<AppOsCallReply> {
    try {
      const written = await repository.set(owner, input);
      if (written.status === 'committed') return { ok: true, result: named ? written.state : withoutName(written.state) };
      return appOsFailure(written.status === 'conflict' ? 'conflict' : 'too_large');
    } catch (err: unknown) {
      console.warn('[computer-identities] write failed', err instanceof Error ? err.name : 'UnknownError');
      return appOsFailure('unavailable');
    }
  }

  return { list, set };
}

/** Called once at platform startup. */
export function registerComputerIdentityOperations(repository: Pick<ComputerIdentityRepository, 'list' | 'set'>): void {
  const handlers = createComputerIdentityHandlers(repository);
  registerPlatformOperationHandler('computers.identity.list', (owner) => handlers.list(owner.clerkUserId));
  registerPlatformOperationHandler('computers.identity.set', (owner, input) => handlers.set(owner.clerkUserId, input));
  registerPlatformOperationHandler('computers.identity.named.list', (owner) => handlers.list(owner.clerkUserId, true));
  registerPlatformOperationHandler('computers.identity.named.set', (owner, input) => handlers.set(owner.clerkUserId, input, true));
}
