import type { Kysely } from 'kysely';
import type { PlatformDB } from '../db.js';
import { studioRailRepository } from '../studio-rail/startup.js';
import type { StudioRailDatabase } from '../studio-rail/repository.js';
import { registerStudioUiOperations } from './operations.js';
import { createStudioUiRepository, type StudioUiDatabase, type StudioUiRepository } from './repository.js';

/**
 * Composable UI: serve `studio.ui.get|patch|undo|reset` once the platform database is ready. The
 * rail surface goes through the D66 rail repository. `onCommitted` is the owner-scoped change
 * publisher; until the platform stream carries `ui.config.changed`, hosts reread on focus.
 */
export function startStudioUi(db: PlatformDB, onCommitted?: (owner: string, surface: string, revision: number) => void): StudioUiRepository {
  const repository = createStudioUiRepository(db.kysely as unknown as Kysely<StudioUiDatabase & StudioRailDatabase>, {
    rail: studioRailRepository(db),
    ...(onCommitted ? { onCommitted } : {}),
  });
  registerStudioUiOperations(repository);
  return repository;
}
