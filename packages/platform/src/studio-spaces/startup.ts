import { appOsFailure, type AppOsCallReply } from '@matrix-os/contracts/app-os';
import type { StudioSpaceComputer } from '@matrix-os/contracts/studio';
import type { Kysely } from 'kysely';
import type { PlatformDB } from '../db.js';
import { readPlacementRows } from '../public-api/computers.js';
import { registerPlatformOperationHandler } from '../public-api/operation-handlers.js';
import { createStudioSpacesRepository, type StudioSpacesDatabase } from './repository.js';

const success = (result: unknown) => ({ ok: true as const, result });
function reply<T>(result: { status: 'ok'; value: T } | { status: 'not_found' | 'conflict' | 'too_large' | 'invalid_request' }): AppOsCallReply {
  return result.status === 'ok' ? success(result.value) : appOsFailure(result.status);
}

export function startStudioSpaces(db: PlatformDB) {
  const repository = createStudioSpacesRepository(db.kysely as unknown as Kysely<StudioSpacesDatabase>);
  async function owns(owner: string, ...computers: (StudioSpaceComputer | undefined)[]) {
    const slots = [...new Set(computers.flatMap((computer) => computer?.kind === 'runtime' ? [computer.runtimeSlot] : []))];
    if (slots.length === 0) return true;
    const found = await readPlacementRows(db, owner, slots);
    return slots.every((slot) => found.some((computer) => computer.runtimeSlot === slot));
  }
  registerPlatformOperationHandler('studio.spaces.list', async ({ clerkUserId }) => success({ spaces: await repository.list(clerkUserId) }));
  registerPlatformOperationHandler('studio.spaces.members', async ({ clerkUserId }, { items }) => success({ memberships: await repository.members(clerkUserId, items) }));
  registerPlatformOperationHandler('studio.spaces.create', async ({ clerkUserId }, input) =>
    await owns(clerkUserId, input.placement?.kind === 'computer' ? input.placement.computer : undefined, input.linkedProject?.folder.computer)
      ? reply(await repository.create(clerkUserId, input)) : appOsFailure('not_found'));
  registerPlatformOperationHandler('studio.spaces.update', async ({ clerkUserId }, input) =>
    await owns(clerkUserId, input.placement?.kind === 'computer' ? input.placement.computer : undefined, input.linkedProject?.folder.computer)
      ? reply(await repository.update(clerkUserId, input)) : appOsFailure('not_found'));
  registerPlatformOperationHandler('studio.spaces.delete', async ({ clerkUserId }, input) => reply(await repository.delete(clerkUserId, input)));
  registerPlatformOperationHandler('studio.spaces.setMembership', async ({ clerkUserId }, input) =>
    await owns(clerkUserId, input.item.computer) ? reply(await repository.setMembership(clerkUserId, input)) : appOsFailure('not_found'));
  registerPlatformOperationHandler('studio.spaces.mapHerdr', async ({ clerkUserId }, input) =>
    await owns(clerkUserId, input.source.computer) ? reply(await repository.mapHerdr(clerkUserId, input)) : appOsFailure('not_found'));
  registerPlatformOperationHandler('studio.spaces.importLegacy', async ({ clerkUserId }, input) =>
    await owns(clerkUserId, input.placement.kind === 'computer' ? input.placement.computer : undefined, ...(input.items ?? []).map(({ computer }) => computer))
      ? reply(await repository.importLegacy(clerkUserId, input)) : appOsFailure('not_found'));
  return repository;
}
