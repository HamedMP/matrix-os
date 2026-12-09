import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { classifyStoreRisk, orgInstallDecision } from '../../../packages/contracts/src/store/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { decideOrgRequest, getOrgStore, listUserOrgs, orgInstallGate, requestOrgApproval, setOrgPolicy } from '../../../packages/platform/src/store/org-store.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';
import { bootstrapPlatformOrganizationDatabase } from '../../../packages/platform/src/organizations/database.js';

let db: PlatformDB;
const NOW = '2026-12-08T03:00:00.000Z';

async function listing(id: string, capabilities: { id: string; actions: string[] }[]) {
  await db.executor.insertInto('store_publishers').values({ id: 'p', owner_clerk_id: null, display_name: 'Sam', kind: 'person', org_id: null, created_at: NOW }).onConflict(oc => oc.column('id').doNothing()).execute();
  await db.executor.insertInto('store_listings').values({ id, publisher_id: 'p', slug: id, name: id, tagline: 't', description: 'd', category: 'work', icon: '{"type":"system","slug":"app"}', accent: null, works_with: '[]', highlights: '[]', visibility: 'public', status: 'live', live_version_id: `${id}@1`, org_id: null, link_token_hash: null, published_at: NOW, created_at: NOW, updated_at: NOW }).execute();
  await db.executor.insertInto('store_listing_versions').values({ id: `${id}@1`, listing_id: id, version: '1.0.0', manifest: '{}', capabilities: JSON.stringify(capabilities), state: 'live', submitted_at: NOW, decided_at: NOW, min_matrix_version: null, artifact_sha256: null, artifact_bytes: null, signature: null, signing_key_id: null, scrub_summary: null, release_notes: null }).execute();
}

beforeAll(async () => {
  ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
  expect(await listUserOrgs(db, 'user_maya')).toEqual([]);
  await bootstrapPlatformOrganizationDatabase(db.kysely as never);
  await sql`INSERT INTO organizations (organization_id, name, slug, ai_submission, lifecycle, source_updated_at) VALUES ('org_acme', 'Acme Studio', 'acme', 'members', 'active', now())`.execute(db.executor);
  for (const [actor, role] of [['user_rosa', 'org:admin'], ['user_maya', 'org:member'], ['user_ben', 'org:member']]) {
    await sql`INSERT INTO organization_memberships (organization_id, actor_id, membership_id, role, state, membership_epoch, source_updated_at) VALUES ('org_acme', ${actor}, ${`m_${actor}`}, ${role}, 'active', 1, now())`.execute(db.executor);
  }
  await listing('board-notes', [{ id: 'notion', actions: ['list_pages'] }]);
  await listing('mail-zero', [{ id: 'gmail', actions: ['send_email'] }]);
}, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

describe('org store (S-C1/S-C2, R-OR-1..5)', () => {
  it('classifies mail, files, payments, CRM writes and admin scopes as broad; everything else is low risk', () => {
    expect(classifyStoreRisk([{ id: 'notion', actions: ['list_pages'] }]).risk).toBe('low');
    expect(classifyStoreRisk([{ id: 'gmail', actions: ['list_messages'] }]).risk).toBe('broad');
    expect(classifyStoreRisk([{ id: 'stripe', actions: ['list_invoices'] }]).risk).toBe('broad');
    expect(classifyStoreRisk([{ id: 'hubspot', actions: ['list_contacts'] }]).risk).toBe('low');
    expect(classifyStoreRisk([{ id: 'hubspot', actions: ['update_contact'] }]).risk).toBe('broad');
    expect(classifyStoreRisk([{ id: 'linear', actions: ['admin_set_role'] }]).risk).toBe('broad');
    expect(orgInstallDecision('anything', 'broad', false)).toBe('instant');
    expect(orgInstallDecision('admin_all', 'low', false)).toBe('approval_required');
  });

  it('by default low-risk apps install instantly and broad ones need approval; non-members are refused', async () => {
    expect((await orgInstallGate(db, 'user_maya', 'org_acme', 'board-notes')).decision).toBe('instant');
    expect(await orgInstallGate(db, 'user_maya', 'org_acme', 'mail-zero')).toMatchObject({ decision: 'approval_required', risk: 'broad', reasons: ['gmail'] });
    await expect(orgInstallGate(db, 'user_eve', 'org_acme', 'board-notes')).rejects.toMatchObject({ code: 'forbidden' });
    expect(await listUserOrgs(db, 'user_maya')).toEqual([{ id: 'org_acme', name: 'Acme Studio', role: 'member' }]);
  });

  it('a pending request is unique; the admin sees it with its scopes; a decision applies exactly once and approves the app for the org', async () => {
    const first = await requestOrgApproval(db, { userId: 'user_maya', userName: 'maya', orgId: 'org_acme', listingId: 'mail-zero', reason: 'Invoices go out from here' });
    const again = await requestOrgApproval(db, { userId: 'user_maya', userName: 'maya', orgId: 'org_acme', listingId: 'mail-zero', reason: 'again' });
    expect(again).toEqual({ id: first.id, created: false });
    const member = await getOrgStore(db, 'user_ben', 'org_acme');
    expect(member).toMatchObject({ role: 'member', memberCount: 3, queue: [] });
    const admin = await getOrgStore(db, 'user_rosa', 'org_acme');
    expect(admin.queue).toEqual([expect.objectContaining({ id: first.id, listingName: 'mail-zero', requester: 'maya', reason: 'Invoices go out from here', scopes: ['gmail.send_email'] })]);
    await expect(decideOrgRequest(db, { userId: 'user_maya', orgId: 'org_acme', requestId: first.id, baseRevision: 1, decision: 'approved' })).rejects.toMatchObject({ code: 'forbidden' });
    expect(await decideOrgRequest(db, { userId: 'user_rosa', orgId: 'org_acme', requestId: first.id, baseRevision: 1, decision: 'approved' })).toEqual({ status: 'approved' });
    await expect(decideOrgRequest(db, { userId: 'user_rosa', orgId: 'org_acme', requestId: first.id, baseRevision: 1, decision: 'declined' })).rejects.toMatchObject({ code: 'conflict' });
    expect((await orgInstallGate(db, 'user_ben', 'org_acme', 'mail-zero')).decision).toBe('instant');
    expect((await getOrgStore(db, 'user_rosa', 'org_acme')).approved).toEqual([expect.objectContaining({ listingId: 'mail-zero', enabled: true })]);
  });

  it('policy changes are admin-only and revision-checked', async () => {
    await expect(setOrgPolicy(db, 'user_maya', 'org_acme', 'anything', 1)).rejects.toMatchObject({ code: 'forbidden' });
    expect(await setOrgPolicy(db, 'user_rosa', 'org_acme', 'admin_all', 1)).toBe(2);
    await expect(setOrgPolicy(db, 'user_rosa', 'org_acme', 'anything', 1)).rejects.toMatchObject({ code: 'conflict' });
    expect((await orgInstallGate(db, 'user_maya', 'org_acme', 'board-notes')).decision).toBe('approval_required');
  });

  it('requests expire after 14 days even when admins remain', async () => {
    const req = await requestOrgApproval(db, { userId: 'user_ben', userName: 'ben', orgId: 'org_acme', listingId: 'board-notes', reason: '', now: new Date('2026-11-01T00:00:00.000Z') });
    const store = await getOrgStore(db, 'user_rosa', 'org_acme', new Date('2026-12-08T03:00:00.000Z'));
    expect(store.queue.some(r => r.id === req.id)).toBe(false);
    const row = await db.executor.selectFrom('org_store_requests').select('status').where('id', '=', req.id).executeTakeFirstOrThrow();
    expect(row.status).toBe('expired');
  });
});
