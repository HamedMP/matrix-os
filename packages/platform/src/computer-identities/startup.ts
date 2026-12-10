import type { Kysely } from 'kysely';
import type { PlatformDB } from '../db.js';
import { registerComputerIdentityOperations } from './operations.js';
import { createComputerIdentityRepository, type ComputerIdentityDatabase, type ComputerIdentityRepository } from './repository.js';

/** Figma section 89: serve `computers.identity.list|set` once the platform database is ready. */
export function startComputerIdentities(db: PlatformDB): ComputerIdentityRepository {
  const repository = createComputerIdentityRepository(db.kysely as unknown as Kysely<ComputerIdentityDatabase>);
  registerComputerIdentityOperations(repository);
  return repository;
}
