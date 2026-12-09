import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { StoreOrgStoreSchema } from '../../../packages/contracts/src/store/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { decideOrgRequest, getOrgStore, orgInstallGate, requestOrgApproval, setOrgApproval, setOrgPolicy } from '../../../packages/platform/src/store/org-store.js';
import { bootstrapPlatformOrganizationDatabase } from '../../../packages/platform/src/organizations/database.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

let db: PlatformDB;
const NOW = '2026-12-09T03:00:00.000Z';
type Capability = { id: string; actions: string[] };
type Visibility = 'public' | 'org' | 'link';
const MAIL: Capability[] = [{ id: 'gmail', actions: ['send_email'] }];

async function listing(id: string, capabilities: Capability[], overrides: { visibility?: Visibility; orgId?: string; owner?: string } = {}) {
  const publisher = `p-${overrides.owner ?? 'none'}`;
  await db.executor.insertInto('store_publishers').values({ id: publisher, owner_clerk_id: overrides.owner ?? null, display_name: 'Sam', kind: 'person', org_id: null, created_at: NOW }).onConflict(oc => oc.column('id').doNothing()).execute();
  await db.executor.insertInto('store_listings').values({ id, publisher_id: publisher, slug: id, name: id, tagline: 't', description: 'd', category: 'work', icon: '{"type":"system","slug":"app"}', accent: null, works_with: '[]', highlights: '[]', visibility: overrides.visibility ?? 'public', status: 'live', live_version_id: `${id}@1`, org_id: overrides.orgId ?? null, link_token_hash: null, published_at: NOW, created_at: NOW, updated_at: NOW }).execute();
  await version(id, 1, capabilities);
}

async function version(listingId: string, n: number, capabilities: Capability[]) {
  const id = `${listingId}@${n}`;
  await db.executor.insertInto('store_listing_versions').values({ id, listing_id: listingId, version: `1.${n - 1}.0`, manifest: '{}', capabilities: JSON.stringify(capabilities), state: 'live', submitted_at: NOW, decided_at: NOW, min_matrix_version: null, artifact_sha256: null, artifact_bytes: null, signature: null, signing_key_id: null, scrub_summary: null, release_notes: null }).execute();
  return id;
}

/** What goLive does: the new release is live and the one before it is withdrawn. */
async function release(listingId: string, n: number, capabilities: Capability[]) {
  await db.executor.updateTable('store_listing_versions').set({ state: 'withdrawn' }).where('listing_id', '=', listingId).where('state', '=', 'live').execute();
  const id = await version(listingId, n, capabilities);
  await db.executor.updateTable('store_listings').set({ live_version_id: id }).where('id', '=', listingId).execute();
  return id;
}

const ADMIN: Record<string, string> = { org_acme: 'user_rosa', org_other: 'user_olga', org_strict: 'user_rosa' };
const ask = (listingId: string, userId = 'user_maya', orgId = 'org_acme') => requestOrgApproval(db, { userId, userName: userId.slice(5), orgId, listingId, reason: '' });
const store = async (orgId = 'org_acme') => StoreOrgStoreSchema.parse(await getOrgStore(db, ADMIN[orgId]!, orgId));
const approve = async (requestId: string, orgId = 'org_acme') => {
  const shown = (await store(orgId)).queue.find(r => r.id === requestId);
  if (!shown) throw new Error('the request is not in the admin queue');
  return decideOrgRequest(db, { userId: ADMIN[orgId]!, orgId, requestId, baseRevision: shown.revision, decision: 'approved', versionId: shown.versionId!, scopesDigest: shown.scopesDigest });
};
const gate = (listingId: string, orgId = 'org_acme', userId = 'user_maya') => orgInstallGate(db, userId, orgId, listingId);
const approvalRow = (listingId: string, orgId = 'org_acme') => db.executor.selectFrom('org_store_listing_approvals').select(['enabled', 'version_id', 'scopes']).where('org_id', '=', orgId).where('listing_id', '=', listingId).executeTakeFirst();
const statusOf = async (id: string) => (await db.executor.selectFrom('org_store_requests').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status;

beforeAll(async () => {
  ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
  await bootstrapPlatformOrganizationDatabase(db.kysely as never);
  for (const [org, name] of [['org_acme', 'Acme Studio'], ['org_other', 'Other Works'], ['org_strict', 'Strict Co']]) {
    await sql`INSERT INTO organizations (organization_id, name, slug, ai_submission, lifecycle, source_updated_at) VALUES (${org}, ${name}, ${org}, 'members', 'active', now())`.execute(db.executor);
  }
  const members = [
    ['org_acme', 'user_rosa', 'org:admin'], ['org_acme', 'user_maya', 'org:member'], ['org_acme', 'user_ben', 'org:member'], ['org_acme', 'user_dual', 'org:member'],
    ['org_other', 'user_olga', 'org:admin'], ['org_other', 'user_dual', 'org:member'],
    ['org_strict', 'user_rosa', 'org:admin'], ['org_strict', 'user_maya', 'org:member'],
  ];
  for (const [org, actor, role] of members) {
    await sql`INSERT INTO organization_memberships (organization_id, actor_id, membership_id, role, state, membership_epoch, source_updated_at) VALUES (${org}, ${actor}, ${`m_${org}_${actor}`}, ${role}, 'active', 1, now())`.execute(db.executor);
  }
  await setOrgPolicy(db, 'user_rosa', 'org_strict', 'admin_all', 1);
}, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

// Codex r8 P0-1. Outcome: an org never allows access no admin was shown.
// Fault: the Allowed toggle created the approval from the live release's full capabilities. One
// call allowed a listing with mail-send access without the admin seeing that scope, and even
// creating the row switched off stored those scopes for a later switch on.
describe('the approval toggle only turns a reviewed approval on or off', () => {
  it('refuses to allow a listing that has no reviewed approval, and stores nothing', async () => {
    await listing('mail-blast', MAIL);
    await expect(setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-blast', true)).rejects.toMatchObject({ code: 'conflict' });
    expect(await approvalRow('mail-blast')).toBeUndefined();
    expect((await gate('mail-blast')).decision).toBe('approval_required');
  });

  it('switching off a listing that has no approval stores no scopes for a later switch on', async () => {
    await expect(setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-blast', false)).rejects.toMatchObject({ code: 'conflict' });
    expect(await approvalRow('mail-blast')).toBeUndefined();
    await expect(setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-blast', true)).rejects.toMatchObject({ code: 'conflict' });
    expect((await gate('mail-blast')).decision).toBe('approval_required');
  });

  it('does not switch on a row that was never bound to a reviewed release', async () => {
    // A row from before approvals named a release: no release, no scopes.
    await db.executor.insertInto('org_store_listing_approvals').values({ org_id: 'org_acme', listing_id: 'mail-blast', enabled: false, version_id: null, scopes: '[]' }).execute();
    await expect(setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-blast', true)).rejects.toMatchObject({ code: 'conflict' });
    expect((await approvalRow('mail-blast'))?.enabled).toBe(false);
  });

  it('turns an approval an admin gave for a request off and back on, with the access that was reviewed', async () => {
    await listing('mail-digest', MAIL);
    await approve((await ask('mail-digest')).id);
    await setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-digest', false);
    expect((await gate('mail-digest')).decision).toBe('approval_required');
    // A broader release goes live while it is off: switching on restores what was reviewed, no more.
    await release('mail-digest', 2, [{ id: 'gmail', actions: ['send_email', 'list_messages'] }]);
    await setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-digest', true);
    expect(await approvalRow('mail-digest')).toMatchObject({ enabled: true, version_id: 'mail-digest@1', scopes: ['gmail.send_email'] });
    expect((await gate('mail-digest')).decision).toBe('approval_required');
  });

  it('is for admins only', async () => {
    await expect(setOrgApproval(db, 'user_maya', 'org_acme', 'mail-digest', false)).rejects.toMatchObject({ code: 'forbidden' });
  });
});
