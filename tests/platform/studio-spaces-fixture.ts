import { sql } from 'kysely';
import { StudioSpaceItemSchema, studioSpaceItemKey } from '@matrix-os/contracts/studio';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { createApp } from '../../packages/platform/src/main.js';
import { issueSyncJwt } from '../../packages/platform/src/sync-jwt.js';
import { JWT_SECRET, stubOrchestrator } from './proxy-routing-test-utils.js';

export const STUDIO_SPACES_FIXTURE_ORIGIN = 'https://app.matrix-os.com';
export const STUDIO_SPACES_FIXTURE_SECRET = 'studio-space-account-deletion-test-secret';

export function createStudioSpacesFixtureApp(db: PlatformDB) {
  return createApp({
    db, orchestrator: stubOrchestrator(), platformSecret: 'test-platform-secret',
    env: { ACCOUNT_DELETION_SECRET: STUDIO_SPACES_FIXTURE_SECRET },
  });
}

export async function studioSpacesFixtureToken(owner: string, runtimeSlot = 'primary') {
  return (await issueSyncJwt({ secret: JWT_SECRET, clerkUserId: owner, handle: 'space-test',
    gatewayUrl: `${STUDIO_SPACES_FIXTURE_ORIGIN}/vm/space-test`, runtimeSlot })).token;
}

export async function seedStudioSpace(db: PlatformDB, owner: string, spaceId: string, name: string) {
  const settings = { name, color: 'violet', pinned: false, placement: { kind: 'all' }, source: { kind: 'created' }, linkedProject: null };
  await sql`INSERT INTO studio_spaces (owner,id,source_key,settings,revision,updated_at)
    VALUES (${owner},${spaceId},${spaceId},${JSON.stringify(settings)}::jsonb,1,now())`.execute(db.executor);
}

export async function seedStudioSpaceMembership(db: PlatformDB, owner: string, spaceId: string, input: unknown, present: boolean) {
  const item = StudioSpaceItemSchema.parse(input);
  const key = studioSpaceItemKey(item);
  await sql`INSERT INTO studio_space_members (owner,space_id,item_key,item,present)
    VALUES (${owner},${spaceId},${key},${JSON.stringify(item)}::jsonb,${present})`.execute(db.executor);
}
