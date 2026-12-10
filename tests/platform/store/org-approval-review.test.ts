import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { StoreOrgActionSchema, StoreOrgStoreSchema } from '../../../packages/contracts/src/store/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { decideOrgRequest, getOrgStore, orgInstallGate, requestOrgApproval, setOrgApproval, setOrgPolicy } from '../../../packages/platform/src/store/org-store.js';
import { bootstrapPlatformOrganizationDatabase } from '../../../packages/platform/src/organizations/database.js';
import { migrateMatrixStore } from '../../../packages/platform/src/database/migrations/matrix-store.js';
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
/** The revision an admin's approved list shows for a listing right now. */
const shownRevision = async (listingId: string, orgId = 'org_acme') => (await store(orgId)).approved.find(a => a.listingId === listingId)!.revision;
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
    await expect(setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-blast', true, 1)).rejects.toMatchObject({ code: 'conflict' });
    expect(await approvalRow('mail-blast')).toBeUndefined();
    expect((await gate('mail-blast')).decision).toBe('approval_required');
  });

  it('switching off a listing that has no approval stores no scopes for a later switch on', async () => {
    await expect(setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-blast', false)).rejects.toMatchObject({ code: 'conflict' });
    expect(await approvalRow('mail-blast')).toBeUndefined();
    await expect(setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-blast', true, 1)).rejects.toMatchObject({ code: 'conflict' });
    expect((await gate('mail-blast')).decision).toBe('approval_required');
  });

  it('does not switch on a row that was never bound to a reviewed release', async () => {
    // A row from before approvals named a release: no release, no scopes.
    await db.executor.insertInto('org_store_listing_approvals').values({ org_id: 'org_acme', listing_id: 'mail-blast', enabled: false, version_id: null, scopes: '[]' }).execute();
    await expect(setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-blast', true, 1)).rejects.toMatchObject({ code: 'conflict' });
    expect((await approvalRow('mail-blast'))?.enabled).toBe(false);
  });

  it('turns an approval an admin gave for a request off and back on, with the access that was reviewed', async () => {
    await listing('mail-digest', MAIL);
    await approve((await ask('mail-digest')).id);
    await setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-digest', false);
    expect((await gate('mail-digest')).decision).toBe('approval_required');
    // A broader release goes live while it is off: switching on restores what was reviewed, no more.
    await release('mail-digest', 2, [{ id: 'gmail', actions: ['send_email', 'list_messages'] }]);
    await setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-digest', true, await shownRevision('mail-digest'));
    expect(await approvalRow('mail-digest')).toMatchObject({ enabled: true, version_id: 'mail-digest@1', scopes: ['gmail.send_email'] });
    expect((await gate('mail-digest')).decision).toBe('approval_required');
  });

  // Codex r9 P1-2. Outcome: an approval one admin took away stays off until an admin who has seen
  // that switches it on. Fault: the toggle named only the listing and the wanted state, so an
  // admin whose list still showed an old "off" row re-enabled it over a newer revocation.
  it('refuses to switch on from a list that is older than another admin\'s revocation', async () => {
    await listing('mail-relay', MAIL);
    await approve((await ask('mail-relay')).id);
    await setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-relay', false);
    // Rosa's list shows the row off at this revision.
    const seen = await shownRevision('mail-relay');
    // Another admin switches it on, looks again, and takes it away.
    await setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-relay', true, seen);
    await setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-relay', false, await shownRevision('mail-relay'));

    await expect(setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-relay', true, seen)).rejects.toMatchObject({ code: 'conflict' });
    expect((await approvalRow('mail-relay'))?.enabled).toBe(false);
    expect((await gate('mail-relay')).decision).toBe('approval_required');
    // After reviewing the current row the same admin can switch it on.
    await setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-relay', true, await shownRevision('mail-relay'));
    expect((await gate('mail-relay')).decision).toBe('instant');
  });

  it('never switches on without the revision the admin saw; switching off needs none, and checks one that is given', async () => {
    await setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-relay', false);
    await expect(setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-relay', true)).rejects.toMatchObject({ code: 'invalid_request' });
    expect((await approvalRow('mail-relay'))?.enabled).toBe(false);
    const seen = await shownRevision('mail-relay');
    await setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-relay', true, seen);
    await expect(setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-relay', false, seen)).rejects.toMatchObject({ code: 'conflict' });
    expect((await approvalRow('mail-relay'))?.enabled).toBe(true);
  });

  it('the action a computer sends carries the revision of the row it showed', () => {
    const action = { type: 'set_approval', listingId: 'mail-relay', enabled: true, baseRevision: 3 };
    expect(StoreOrgActionSchema.parse(action)).toEqual(action);
    expect(StoreOrgActionSchema.safeParse({ ...action, baseRevision: 0 }).success).toBe(false);
  });

  it('is for admins only', async () => {
    await expect(setOrgApproval(db, 'user_maya', 'org_acme', 'mail-digest', false)).rejects.toMatchObject({ code: 'forbidden' });
  });
});

// Codex r8 P0-2. Outcome: an org's admins see only listings they could be served.
// Fault: a request needed only that the requester could see the listing. A publisher in an org
// asked that org to approve their own link-only listing, and its admins were shown the private
// release and everything it can do. The queue also joined the listing as it is now, so a listing
// that turned private kept showing its (new) name.
describe('the org queue and approvals show only listings the org can be served', () => {
  it('a member cannot ask the org about their own link-only listing', async () => {
    await listing('ben-private', MAIL, { visibility: 'link', owner: 'user_ben' });
    await expect(ask('ben-private', 'user_ben')).rejects.toMatchObject({ code: 'not_found' });
    expect((await store()).queue.map(r => r.listingId)).not.toContain('ben-private');
  });

  it('an org-only listing can be asked about in its own org and in no other', async () => {
    await listing('other-internal', MAIL, { visibility: 'org', orgId: 'org_other' });
    // A member of both orgs can be served it, but org_acme's admins cannot.
    await expect(ask('other-internal', 'user_dual', 'org_acme')).rejects.toMatchObject({ code: 'not_found' });
    const asked = await ask('other-internal', 'user_dual', 'org_other');
    expect((await store('org_other')).queue.map(r => r.id)).toContain(asked.id);
    expect((await store('org_acme')).queue.map(r => r.listingId)).not.toContain('other-internal');
  });

  it('a request written for a private listing is not shown to the org\'s admins and cannot be approved', async () => {
    // What the earlier rule allowed: the publisher's request for their link-only listing.
    await db.executor.insertInto('org_store_requests').values({ id: '00000000-0000-4000-8000-000000000001', org_id: 'org_acme', requester_clerk_id: 'user_ben', requester_name: 'ben', listing_id: 'ben-private', reason: '', scopes: '["gmail.send_email"]', decided_by: null, created_at: new Date().toISOString(), decided_at: null, version_id: 'ben-private@1' }).execute();
    const seen = await store();
    expect(seen.queue.map(r => r.listingId)).not.toContain('ben-private');
    expect(JSON.stringify(seen)).not.toContain('ben-private');
    // The requester does not get it back through the org store either.
    expect((await getOrgStore(db, 'user_ben', 'org_acme')).queue.map(r => r.listingId)).not.toContain('ben-private');
    await expect(decideOrgRequest(db, { userId: 'user_rosa', orgId: 'org_acme', requestId: '00000000-0000-4000-8000-000000000001', baseRevision: 1, decision: 'approved', versionId: 'ben-private@1', scopesDigest: 'a'.repeat(64) })).rejects.toMatchObject({ code: 'conflict' });
    expect(await approvalRow('ben-private')).toBeUndefined();
  });

  it('a listing that turns private leaves the queue and the approved list, name and scopes included', async () => {
    await listing('went-private', MAIL);
    await listing('approved-then-private', MAIL);
    const waiting = await ask('went-private');
    await approve((await ask('approved-then-private')).id);
    const before = await store();
    expect(before.queue.map(r => r.listingId)).toContain('went-private');
    expect(before.approved.map(a => a.listingId)).toContain('approved-then-private');

    // The publisher makes both link-only and renames them.
    await db.executor.updateTable('store_listings').set({ visibility: 'link', name: 'Secret plan' }).where('id', 'in', ['went-private', 'approved-then-private']).execute();
    const after = await store();
    expect(after.queue.map(r => r.listingId)).not.toContain('went-private');
    expect(after.approved.map(a => a.listingId)).not.toContain('approved-then-private');
    expect(JSON.stringify(after)).not.toContain('Secret plan');
    // An admin who still holds the request cannot approve what they could not be shown now.
    const held = before.queue.find(r => r.id === waiting.id)!;
    await expect(decideOrgRequest(db, { userId: 'user_rosa', orgId: 'org_acme', requestId: held.id, baseRevision: held.revision, decision: 'approved', versionId: held.versionId!, scopesDigest: held.scopesDigest })).rejects.toMatchObject({ code: 'conflict' });
    expect(await statusOf(waiting.id)).toBe('pending');
    // Taking the approval away is always allowed; giving it back needs a listing they can be shown.
    await setOrgApproval(db, 'user_rosa', 'org_acme', 'approved-then-private', false);
    await expect(setOrgApproval(db, 'user_rosa', 'org_acme', 'approved-then-private', true, 1)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('a listing that is taken down leaves the queue too', async () => {
    await listing('taken-down', MAIL);
    await ask('taken-down');
    await db.executor.updateTable('store_listings').set({ status: 'removed' }).where('id', '=', 'taken-down').execute();
    expect((await store()).queue.map(r => r.listingId)).not.toContain('taken-down');
  });
});

// Codex r8 P1-4. Outcome: approving a request lets the member install, whatever the app declares.
// Fault: the approval row was written only when a declared scope was missing from it. A release
// with no scopes has none missing, so in an org that requires approval for everything the admin
// approved, was told the live release is covered, and the member stayed blocked.
describe('approving a release that declares no access enables it', () => {
  it('lets the member in after the admin approves, and says so from the state the gate reads', async () => {
    await listing('plain-notes', []);
    expect((await gate('plain-notes', 'org_strict')).decision).toBe('approval_required');
    const asked = await ask('plain-notes', 'user_maya', 'org_strict');
    expect(await approve(asked.id, 'org_strict')).toEqual({ status: 'approved', versionId: 'plain-notes@1', coversLive: true });
    expect(await approvalRow('plain-notes', 'org_strict')).toMatchObject({ enabled: true, version_id: 'plain-notes@1', scopes: [] });
    expect((await gate('plain-notes', 'org_strict')).decision).toBe('instant');
  });

  it('approving again after the approval was switched off switches it back on', async () => {
    await setOrgApproval(db, 'user_rosa', 'org_strict', 'plain-notes', false);
    expect((await gate('plain-notes', 'org_strict')).decision).toBe('approval_required');
    expect((await approve((await ask('plain-notes', 'user_maya', 'org_strict')).id, 'org_strict')).coversLive).toBe(true);
    expect((await gate('plain-notes', 'org_strict')).decision).toBe('instant');
  });
});

// Codex r8 P2-1. Outcome: access an org approved stays approved until an admin takes it away.
// Fault: past 512 scopes the stored union was replaced with the newest release's set, so approving
// one more release silently removed everything approved before it.
describe('an approval never drops access the org already approved', () => {
  /** 128 scopes that no other release number shares: 8 services with 16 actions each. */
  const full = (n: number): Capability[] => Array.from({ length: 8 }, (_, s) => ({ id: `svc_${n}_${s}`, actions: Array.from({ length: 16 }, (_, a) => `list_item_${a}`) }));

  it('refuses the approval that would not fit, changes nothing, and fits again once an admin resets', async () => {
    await listing('everything-app', full(1));
    await approve((await ask('everything-app')).id);
    for (const n of [2, 3, 4]) {
      await release('everything-app', n, full(n));
      expect((await approve((await ask('everything-app')).id)).coversLive).toBe(true);
    }
    expect(((await approvalRow('everything-app'))!.scopes as string[])).toHaveLength(512);

    // A fifth disjoint release would take the union to 640.
    await release('everything-app', 5, full(5));
    const fifth = await ask('everything-app');
    await expect(approve(fifth.id)).rejects.toMatchObject({ code: 'too_large' });
    expect(await statusOf(fifth.id)).toBe('pending');
    const kept = (await approvalRow('everything-app'))!;
    expect(kept).toMatchObject({ enabled: true, version_id: 'everything-app@4' });
    expect(kept.scopes as string[]).toHaveLength(512);
    expect(kept.scopes).toContain('svc_1_0.list_item_0');

    // The reset is the admin's and explicit: switch the approval off, then approve the request.
    await setOrgApproval(db, 'user_rosa', 'org_acme', 'everything-app', false);
    expect(await approve(fifth.id)).toEqual({ status: 'approved', versionId: 'everything-app@5', coversLive: true });
    expect((await approvalRow('everything-app'))!.scopes as string[]).toHaveLength(128);
    expect((await gate('everything-app')).decision).toBe('instant');
  });
});

// Codex r9 (round-8 P0-1, PARTIAL). Outcome: only access an admin reviewed lets a member install.
// Fault: before approvals needed a request, the Allowed toggle wrote a row with the live release
// and all its scopes, unseen by any admin. Such a row names a release, so the gate still honored
// it while it was on, and the toggle could switch it back on.
describe('an approval nobody reviewed counts for nothing', () => {
  /** What the old toggle stored: the live release and everything it declares, with no decision behind it. */
  const legacyRow = (listingId: string, enabled: boolean, scopes: string[]) =>
    db.executor.insertInto('org_store_listing_approvals').values({ org_id: 'org_acme', listing_id: listingId, enabled, version_id: `${listingId}@1`, scopes: JSON.stringify(scopes) }).execute();

  it('does not let a member in on a toggle-created approval that is on, and does not list it as approved', async () => {
    await listing('mail-legacy-on', MAIL);
    await legacyRow('mail-legacy-on', true, ['gmail.send_email']);
    expect((await gate('mail-legacy-on')).decision).toBe('approval_required');
    expect((await store()).approved.map(a => a.listingId)).not.toContain('mail-legacy-on');
  });

  it('does not switch a toggle-created approval back on', async () => {
    await listing('mail-legacy-off', MAIL);
    await legacyRow('mail-legacy-off', false, ['gmail.send_email']);
    await expect(setOrgApproval(db, 'user_rosa', 'org_acme', 'mail-legacy-off', true, 1)).rejects.toMatchObject({ code: 'conflict' });
    expect((await approvalRow('mail-legacy-off'))?.enabled).toBe(false);
    expect((await gate('mail-legacy-off')).decision).toBe('approval_required');
  });

  it('approving a request replaces the unreviewed access with what the admin was shown', async () => {
    await listing('mail-legacy-wide', MAIL);
    await legacyRow('mail-legacy-wide', true, ['gmail.send_email', 'stripe.create_refund']);
    expect((await approve((await ask('mail-legacy-wide')).id)).coversLive).toBe(true);
    expect(await approvalRow('mail-legacy-wide')).toMatchObject({ enabled: true, version_id: 'mail-legacy-wide@1', scopes: ['gmail.send_email'] });
    // The scope only the old toggle stored was never reviewed: a release that uses it still waits.
    await release('mail-legacy-wide', 2, [{ id: 'gmail', actions: ['send_email'] }, { id: 'stripe', actions: ['create_refund'] }]);
    expect((await gate('mail-legacy-wide')).decision).toBe('approval_required');
  });

  it('the upgrade keeps an existing approval that a decided request stands behind, and no other', async () => {
    // Reviewed before the upgrade: an approved request for the same release shows the same access.
    await listing('mail-kept', MAIL);
    await approve((await ask('mail-kept')).id);
    await db.executor.updateTable('org_store_listing_approvals').set({ reviewed_version_id: null }).where('listing_id', 'in', ['mail-kept', 'mail-legacy-on']).execute();
    // A toggle-created row whose scopes go past what its approved request showed stays unreviewed.
    await listing('mail-wider', MAIL);
    await approve((await ask('mail-wider')).id);
    await db.executor.updateTable('org_store_listing_approvals').set({ reviewed_version_id: null, scopes: JSON.stringify(['gmail.send_email', 'stripe.create_refund']) }).where('listing_id', '=', 'mail-wider').execute();

    await migrateMatrixStore(db.kysely as never);

    expect((await gate('mail-kept')).decision).toBe('instant');
    expect((await gate('mail-legacy-on')).decision).toBe('approval_required');
    expect((await gate('mail-wider')).decision).toBe('approval_required');
  });
});
