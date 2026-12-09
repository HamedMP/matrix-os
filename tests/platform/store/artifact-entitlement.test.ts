import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { memoryArtifacts } from '../../../packages/platform/src/store/artifact-store.js';
import { signedArtifactFor } from '../../../packages/platform/src/store/submissions.js';
import { resolveStoreSigner } from '../../../packages/platform/src/store/signing.js';
import { bootstrapPlatformOrganizationDatabase } from '../../../packages/platform/src/organizations/database.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/**
 * Codex P0: an artifact is the app itself. Who may download it follows the listing's visibility:
 * public for anyone, link for the publisher only (no share-token flow yet), org for current members.
 */
let db: PlatformDB;
const NOW = '2026-12-08T03:00:00.000Z';
const artifacts = memoryArtifacts();
const signer = resolveStoreSigner({ NODE_ENV: 'test' })!;
const bytes = Buffer.from(JSON.stringify({ format: 'matrix-store-artifact/1', files: [{ path: 'index.html', base64: Buffer.from('<html>private</html>').toString('base64') }] }));
const sha = createHash('sha256').update(bytes).digest('hex');

async function listing(id: string, visibility: 'public' | 'org' | 'link', orgId: string | null = null) {
  await db.executor.insertInto('store_publishers').values({ id: 'pub-sam', owner_clerk_id: 'user_sam', display_name: 'Sam', kind: 'person', org_id: null, created_at: NOW }).onConflict(oc => oc.column('id').doNothing()).execute();
  await db.executor.insertInto('store_listings').values({ id, publisher_id: 'pub-sam', slug: id, name: id, tagline: 't', description: 'd', category: 'work', icon: '{"type":"system","slug":"app"}', accent: null, works_with: '[]', highlights: '[]', visibility, status: 'live', live_version_id: `${id}@1`, org_id: orgId, link_token_hash: null, published_at: NOW, created_at: NOW, updated_at: NOW }).execute();
  await db.executor.insertInto('store_listing_versions').values({ id: `${id}@1`, listing_id: id, version: '1.0.0', manifest: '{}', capabilities: '[]', state: 'live', submitted_at: NOW, decided_at: NOW, min_matrix_version: null, artifact_sha256: sha, artifact_bytes: bytes.length, signature: null, signing_key_id: null, scrub_summary: null, release_notes: null }).execute();
}
const download = (listingId: string, userId: string) => signedArtifactFor(db, artifacts, signer, listingId, userId);

beforeAll(async () => {
  ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
  await artifacts.put(sha, bytes);
  await bootstrapPlatformOrganizationDatabase(db.kysely as never);
  await sql`INSERT INTO organizations (organization_id, name, slug, ai_submission, lifecycle, source_updated_at) VALUES ('org_acme', 'Acme Studio', 'acme', 'members', 'active', now())`.execute(db.executor);
  for (const [actor, state] of [['user_maya', 'active'], ['user_left', 'removed']]) {
    await sql`INSERT INTO organization_memberships (organization_id, actor_id, membership_id, role, state, membership_epoch, source_updated_at) VALUES ('org_acme', ${actor}, ${`m_${actor}`}, 'org:member', ${state}, 1, now())`.execute(db.executor);
  }
}, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

describe('store artifact entitlement (Codex P0)', () => {
  it('a public listing is served to any computer', async () => {
    await listing('open-app', 'public');
    await expect(download('open-app', 'user_stranger')).resolves.toMatchObject({ listingId: 'open-app', artifactSha256: sha });
  });

  it('a link-only listing is served to its publisher and to nobody who merely knows its id', async () => {
    await listing('link-app', 'link');
    await expect(download('link-app', 'user_sam')).resolves.toMatchObject({ listingId: 'link-app' });
    await expect(download('link-app', 'user_stranger')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('a public listing switched to link stops being served to others', async () => {
    await listing('was-public', 'public');
    await expect(download('was-public', 'user_stranger')).resolves.toMatchObject({ listingId: 'was-public' });
    await db.executor.updateTable('store_listings').set({ visibility: 'link' }).where('id', '=', 'was-public').execute();
    await expect(download('was-public', 'user_stranger')).rejects.toMatchObject({ code: 'not_found' });
    await expect(download('was-public', 'user_sam')).resolves.toMatchObject({ listingId: 'was-public' });
  });

  it('an org listing is served to current members of its org only', async () => {
    await listing('org-app', 'org', 'org_acme');
    await expect(download('org-app', 'user_maya')).resolves.toMatchObject({ listingId: 'org-app' });
    await expect(download('org-app', 'user_sam')).resolves.toMatchObject({ listingId: 'org-app' });
    await expect(download('org-app', 'user_left')).rejects.toMatchObject({ code: 'not_found' });
    await expect(download('org-app', 'user_stranger')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('an org listing with no org on record is served to its publisher only', async () => {
    await listing('org-orphan', 'org', null);
    await expect(download('org-orphan', 'user_maya')).rejects.toMatchObject({ code: 'not_found' });
    await expect(download('org-orphan', 'user_sam')).resolves.toMatchObject({ listingId: 'org-orphan' });
  });
});
