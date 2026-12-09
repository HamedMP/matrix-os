import { appOsFailure, type AppOsCallReply } from '@matrix-os/contracts/app-os';
import type { StudioRailSetInput } from '@matrix-os/contracts/studio';
import { registerPlatformOperationHandler } from '../public-api/operation-handlers.js';
import type { StudioRailRepository } from './repository.js';

/**
 * `studio.rail.get|set` (D66). The platform route has validated the input and resolved the owner
 * from the session before these run. Storage failures map to the generic `unavailable` error.
 */
export function createStudioRailHandlers(repository: Pick<StudioRailRepository, 'get' | 'set'>) {
  async function get(owner: string): Promise<AppOsCallReply> {
    try {
      return { ok: true, result: await repository.get(owner) };
    } catch (err: unknown) {
      console.warn('[studio-rail] read failed', err instanceof Error ? err.name : 'UnknownError');
      return appOsFailure('unavailable');
    }
  }

  async function set(owner: string, input: StudioRailSetInput): Promise<AppOsCallReply> {
    try {
      const written = await repository.set(owner, input);
      return written.status === 'committed' ? { ok: true, result: written.prefs } : appOsFailure('conflict');
    } catch (err: unknown) {
      console.warn('[studio-rail] write failed', err instanceof Error ? err.name : 'UnknownError');
      return appOsFailure('unavailable');
    }
  }

  return { get, set };
}

/** Called once at platform startup. */
export function registerStudioRailOperations(repository: Pick<StudioRailRepository, 'get' | 'set'>): void {
  const handlers = createStudioRailHandlers(repository);
  registerPlatformOperationHandler('studio.rail.get', (owner) => handlers.get(owner.clerkUserId));
  registerPlatformOperationHandler('studio.rail.set', (owner, input) => handlers.set(owner.clerkUserId, input));
}
