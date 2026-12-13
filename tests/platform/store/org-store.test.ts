import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { classifyStoreRisk, orgInstallDecision } from '../../../packages/contracts/src/store/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { decideOrgRequest, getOrgStore, listUserOrgs, orgInstallGate, requestOrgApproval, setOrgApproval, setOrgPolicy } from '../../../packages/platform/src/store/org-store.js';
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
    expect(again).toMatchObject({ id: first.id, created: false });
    const member = await getOrgStore(db, 'user_ben', 'org_acme');
    expect(member).toMatchObject({ role: 'member', memberCount: 3, queue: [] });
    const admin = await getOrgStore(db, 'user_rosa', 'org_acme');
    expect(admin.queue).toEqual([expect.objectContaining({ id: first.id, listingName: 'mail-zero', requester: 'maya', reason: 'Invoices go out from here', scopes: ['gmail.send_email'] })]);
    const shown = { versionId: admin.queue[0]!.versionId!, scopesDigest: admin.queue[0]!.scopesDigest };
    await expect(decideOrgRequest(db, { userId: 'user_maya', orgId: 'org_acme', requestId: first.id, baseRevision: 1, decision: 'approved', ...shown })).rejects.toMatchObject({ code: 'forbidden' });
    expect(await decideOrgRequest(db, { userId: 'user_rosa', orgId: 'org_acme', requestId: first.id, baseRevision: 1, decision: 'approved', ...shown })).toEqual({ status: 'approved', versionId: 'mail-zero@1', coversLive: true });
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

// Codex r5 P0-2. Fault: an approval stored by listing id alone, so a later release that asks for
// more (mail, payments) installed under the approval an admin gave an earlier, narrower release.
describe('an org approval covers the release the admin reviewed (R-OR-3, R-OR-5)', () => {
  /** Publishes another version of a listing and makes it the live one. */
  async function release(listingId: string, n: number, capabilities: { id: string; actions: string[] }[]) {
    const id = `${listingId}@${n}`;
    await db.executor.insertInto('store_listing_versions').values({ id, listing_id: listingId, version: `1.${n}.0`, manifest: '{}', capabilities: JSON.stringify(capabilities), state: 'live', submitted_at: NOW, decided_at: NOW, min_matrix_version: null, artifact_sha256: null, artifact_bytes: null, signature: null, signing_key_id: null, scrub_summary: null, release_notes: null }).execute();
    await db.executor.updateTable('store_listings').set({ live_version_id: id }).where('id', '=', listingId).execute();
    return id;
  }
  const approve = async (listingId: string) => {
    const request = await requestOrgApproval(db, { userId: 'user_maya', userName: 'maya', orgId: 'org_beta', listingId, reason: '' });
    return request.id;
  };
  /** The admin approves what the queue shows them for this request. */
  const decide = async (requestId: string) => {
    const shown = (await getOrgStore(db, 'user_rosa', 'org_beta')).queue.find(r => r.id === requestId)!;
    return decideOrgRequest(db, { userId: 'user_rosa', orgId: 'org_beta', requestId, baseRevision: 1, decision: 'approved', versionId: shown.versionId!, scopesDigest: shown.scopesDigest });
  };

  beforeAll(async () => {
    await sql`INSERT INTO organizations (organization_id, name, slug, ai_submission, lifecycle, source_updated_at) VALUES ('org_beta', 'Beta Works', 'beta', 'members', 'active', now())`.execute(db.executor);
    for (const [actor, role] of [['user_rosa', 'org:admin'], ['user_maya', 'org:member']]) {
      await sql`INSERT INTO organization_memberships (organization_id, actor_id, membership_id, role, state, membership_epoch, source_updated_at) VALUES ('org_beta', ${actor}, ${`beta_${actor}`}, ${role}, 'active', 1, now())`.execute(db.executor);
    }
  });

  it('answers the gate with the release it judged', async () => {
    await listing('inbox-helper', [{ id: 'gmail', actions: ['send_email'] }]);
    expect(await orgInstallGate(db, 'user_maya', 'org_beta', 'inbox-helper')).toEqual({
      decision: 'approval_required', risk: 'broad', reasons: ['gmail'], versionId: 'inbox-helper@1',
    });
  });

  it('a later release that asks for more needs its own approval; one that asks for no more keeps it', async () => {
    await decide(await approve('inbox-helper'));
    expect((await orgInstallGate(db, 'user_maya', 'org_beta', 'inbox-helper')).decision).toBe('instant');

    // The publisher ships a release that also reads mail and reaches payments.
    await release('inbox-helper', 2, [{ id: 'gmail', actions: ['send_email', 'list_messages'] }, { id: 'stripe', actions: ['list_invoices'] }]);
    expect(await orgInstallGate(db, 'user_maya', 'org_beta', 'inbox-helper')).toMatchObject({ decision: 'approval_required', versionId: 'inbox-helper@2' });
    expect(await orgInstallGate(db, 'user_maya', 'org_beta', 'inbox-helper', 'inbox-helper@2')).toMatchObject({ decision: 'approval_required', versionId: 'inbox-helper@2' });
    // The release before it is no longer the one a computer is served: it has no answer.
    await expect(orgInstallGate(db, 'user_maya', 'org_beta', 'inbox-helper', 'inbox-helper@1')).rejects.toMatchObject({ code: 'not_found' });

    // A release that drops back to what was approved needs nothing new.
    await release('inbox-helper', 3, [{ id: 'gmail', actions: ['send_email'] }]);
    expect((await orgInstallGate(db, 'user_maya', 'org_beta', 'inbox-helper')).decision).toBe('instant');
  });

  it('an approval is for the release the member asked about, not one published while the request waited', async () => {
    await listing('ledger-sync', [{ id: 'quickbooks', actions: ['list_invoices'] }]);
    const requestId = await approve('ledger-sync');
    await release('ledger-sync', 2, [{ id: 'quickbooks', actions: ['list_invoices', 'create_payment'] }]);
    await decide(requestId);
    expect(await orgInstallGate(db, 'user_maya', 'org_beta', 'ledger-sync')).toMatchObject({ decision: 'approval_required', versionId: 'ledger-sync@2' });
    // What was approved is the first release's access: a release that asks for no more is let in.
    await release('ledger-sync', 3, [{ id: 'quickbooks', actions: ['list_invoices'] }]);
    expect((await orgInstallGate(db, 'user_maya', 'org_beta', 'ledger-sync')).decision).toBe('instant');
  });

  it('turning an approval off and on again restores what was reviewed, never more', async () => {
    await setOrgApproval(db, 'user_rosa', 'org_beta', 'ledger-sync', false);
    expect((await orgInstallGate(db, 'user_maya', 'org_beta', 'ledger-sync')).decision).toBe('approval_required');
    const shown = (await getOrgStore(db, 'user_rosa', 'org_beta')).approved.find(a => a.listingId === 'ledger-sync')!;
    await setOrgApproval(db, 'user_rosa', 'org_beta', 'ledger-sync', true, shown.revision);
    expect((await orgInstallGate(db, 'user_maya', 'org_beta', 'ledger-sync')).decision).toBe('instant');
    await release('ledger-sync', 4, [{ id: 'quickbooks', actions: ['list_invoices', 'create_payment'] }]);
    expect((await orgInstallGate(db, 'user_maya', 'org_beta', 'ledger-sync')).decision).toBe('approval_required');
  });

  // Codex r8 P0-1: the toggle gave a first approval for scopes no admin was shown.
  it('an admin cannot approve a listing directly: a first approval answers a request', async () => {
    await listing('pay-desk', [{ id: 'stripe', actions: ['list_invoices'] }]);
    await expect(setOrgApproval(db, 'user_rosa', 'org_beta', 'pay-desk', true, 1)).rejects.toMatchObject({ code: 'conflict' });
    expect((await orgInstallGate(db, 'user_maya', 'org_beta', 'pay-desk')).decision).toBe('approval_required');
    await decide(await approve('pay-desk'));
    expect((await orgInstallGate(db, 'user_maya', 'org_beta', 'pay-desk')).decision).toBe('instant');
    await release('pay-desk', 2, [{ id: 'stripe', actions: ['list_invoices', 'create_refund'] }]);
    expect((await orgInstallGate(db, 'user_maya', 'org_beta', 'pay-desk')).decision).toBe('approval_required');
  });

  it('a release that is not this listing\'s has no answer', async () => {
    await expect(orgInstallGate(db, 'user_maya', 'org_beta', 'pay-desk', 'ledger-sync@1')).rejects.toMatchObject({ code: 'not_found' });
    await expect(orgInstallGate(db, 'user_maya', 'org_beta', 'pay-desk', 'pay-desk@9')).rejects.toMatchObject({ code: 'not_found' });
  });
});
