import { appOsFailure, type AppOsCallReply } from '@matrix-os/contracts/app-os';
import type { StudioUiSelection } from '@matrix-os/contracts/public-api';
import type { UiConfigPatchInput } from '@matrix-os/contracts/studio';
import { registerPlatformOperationHandler } from '../public-api/operation-handlers.js';
import type { SidebarUiWrite, StudioUiRepository, StudioUiWrite } from './repository.js';

type Repository = Pick<StudioUiRepository, 'get' | 'patch' | 'undo' | 'reset' | 'getSidebar' | 'patchSidebar' | 'undoSidebar' | 'resetSidebar'>;

/**
 * `studio.ui.get|patch|undo|reset` (composable UI). The platform route has validated the input
 * and resolved the owner from the session before these run. A stale `baseRevision` is
 * `conflict`, an invalid patch `invalid_request` (its detail names a path, never a value), and
 * storage failures the generic `unavailable`.
 */
export function createStudioUiHandlers(repository: Repository) {
  const reply = (written: StudioUiWrite | SidebarUiWrite): AppOsCallReply => (written.status === 'committed'
    ? { ok: true, result: written.config }
    : appOsFailure(written.status === 'invalid' ? 'invalid_request' : written.status));
  const guarded = async (what: string, work: () => Promise<AppOsCallReply>): Promise<AppOsCallReply> => {
    try {
      return await work();
    } catch (err: unknown) {
      console.warn(`[studio-ui] ${what} failed`, err instanceof Error ? err.name : 'UnknownError');
      return appOsFailure('unavailable');
    }
  };
  return {
    get: (owner: string, input: StudioUiSelection) =>
      guarded('read', async () => ({
        ok: true, result: 'sidebarConfigVersion' in input ? await repository.getSidebar(owner) : await repository.get(owner, input.surface),
      })),
    patch: (owner: string, input: StudioUiSelection & UiConfigPatchInput) =>
      guarded('patch', async () => {
        const patch = { baseRevision: input.baseRevision, patch: input.patch };
        return reply('sidebarConfigVersion' in input
          ? await repository.patchSidebar(owner, patch, 2) : await repository.patch(owner, input.surface, patch));
      }),
    undo: (owner: string, input: StudioUiSelection & { baseRevision: number }) =>
      guarded('undo', async () => reply('sidebarConfigVersion' in input
        ? await repository.undoSidebar(owner, input, 2) : await repository.undo(owner, input.surface, input))),
    reset: (owner: string, input: StudioUiSelection & { baseRevision: number }) =>
      guarded('reset', async () => reply('sidebarConfigVersion' in input
        ? await repository.resetSidebar(owner, input, 2) : await repository.reset(owner, input.surface, input))),
  };
}

/** Called once at platform startup. */
export function registerStudioUiOperations(repository: Repository): void {
  const handlers = createStudioUiHandlers(repository);
  registerPlatformOperationHandler('studio.ui.get', (owner, input) => handlers.get(owner.clerkUserId, input));
  registerPlatformOperationHandler('studio.ui.patch', (owner, input) => handlers.patch(owner.clerkUserId, input));
  registerPlatformOperationHandler('studio.ui.undo', (owner, input) => handlers.undo(owner.clerkUserId, input));
  registerPlatformOperationHandler('studio.ui.reset', (owner, input) => handlers.reset(owner.clerkUserId, input));
}
