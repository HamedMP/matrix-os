import type { Kysely } from 'kysely';
import type { PlatformDB } from '../db.js';
import { registerStudioRailOperations } from './operations.js';
import { createStudioRailRepository, type StudioRailDatabase, type StudioRailRepository } from './repository.js';

export function studioRailRepository(db: PlatformDB, onCommitted?: (owner: string, revision: number) => void): StudioRailRepository {
  return createStudioRailRepository(db.kysely as unknown as Kysely<StudioRailDatabase>, { onCommitted });
}

/**
 * D66: serve `studio.rail.get|set` once the platform database is ready. `onCommitted` is the
 * owner-scoped `studio.rail.events` publisher; WS-2's A4/S5 stream supplies it once the platform
 * stream route exists. Until then hosts converge on their next read.
 */
export function startStudioRail(db: PlatformDB, onCommitted?: (owner: string, revision: number) => void): StudioRailRepository {
  const repository = studioRailRepository(db, onCommitted);
  registerStudioRailOperations(repository);
  return repository;
}
