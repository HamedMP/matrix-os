import { appOsFailure, type AppOsCallReply } from '@matrix-os/contracts/app-os';
import type { ComputerIdentitySetInput } from '@matrix-os/contracts/studio';
import { registerPlatformOperationHandler } from '../public-api/operation-handlers.js';
import type { ComputerIdentityRepository } from './repository.js';

/**
 * `computers.identity.list|set` (Figma section 89). The platform route has validated the input and resolved the owner
 * from the session before these run. A stale revision is `conflict`, a full store `too_large`; storage failures map
 * to the generic `unavailable` error.
 */
export function createComputerIdentityHandlers(repository: Pick<ComputerIdentityRepository, 'list' | 'set'>) {
  async function list(owner: string): Promise<AppOsCallReply> {
    try {
      return { ok: true, result: { items: await repository.list(owner) } };
    } catch (err: unknown) {
      console.warn('[computer-identities] read failed', err instanceof Error ? err.name : 'UnknownError');
      return appOsFailure('unavailable');
    }
  }

  async function set(owner: string, input: ComputerIdentitySetInput): Promise<AppOsCallReply> {
    try {
      const written = await repository.set(owner, input);
      if (written.status === 'committed') return { ok: true, result: written.state };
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
}
