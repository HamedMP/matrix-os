import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { StoreOrgStoreSchema } from '../../../packages/contracts/src/store/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { decideOrgRequest, getOrgStore, orgInstallGate, requestOrgApproval, storeScopeDigest } from '../../../packages/platform/src/store/org-store.js';
import { bootstrapPlatformOrganizationDatabase } from '../../../packages/platform/src/organizations/database.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

let db: PlatformDB;
const NOW = '2026-12-08T03:00:00.000Z';
type Capability = { id: string; actions: string[] };

async function listing(id: string, capabilities: Capability[], overrides: { visibility?: 'public' | 'org' | 'link'; status?: 'draft' | 'live' | 'removed'; owner?: string | null } = {}) {
  const publisher = `p-${overrides.owner ?? 'none'}`;
  await db.executor.insertInto('store_publishers').values({ id: publisher, owner_clerk_id: overrides.owner ?? null, display_name: 'Sam', kind: 'person', org_id: null, created_at: NOW }).onConflict(oc => oc.column('id').doNothing()).execute();
  await db.executor.insertInto('store_listings').values({ id, publisher_id: publisher, slug: id, name: id, tagline: 't', description: 'd', category: 'work', icon: '{"type":"system","slug":"app"}', accent: null, works_with: '[]', highlights: '[]', visibility: overrides.visibility ?? 'public', status: overrides.status ?? 'live', live_version_id: `${id}@1`, org_id: null, link_token_hash: null, published_at: NOW, created_at: NOW, updated_at: NOW }).execute();
  await version(id, 1, capabilities, 'live');
}

async function version(listingId: string, n: number, capabilities: Capability[], state: 'checks' | 'in_review' | 'live' | 'rejected' | 'withdrawn') {
  const id = `${listingId}@${n}`;
  await db.executor.insertInto('store_listing_versions').values({ id, listing_id: listingId, version: `1.${n - 1}.0`, manifest: '{}', capabilities: JSON.stringify(capabilities), state, submitted_at: NOW, decided_at: NOW, min_matrix_version: null, artifact_sha256: null, artifact_bytes: null, signature: null, signing_key_id: null, scrub_summary: null, release_notes: null }).execute();
  return id;
}

/** What goLive does: the new release is live and the one before it is withdrawn. */
async function release(listingId: string, n: number, capabilities: Capability[]) {
  await db.executor.updateTable('store_listing_versions').set({ state: 'withdrawn' }).where('listing_id', '=', listingId).where('state', '=', 'live').execute();
  const id = await version(listingId, n, capabilities, 'live');
  await db.executor.updateTable('store_listings').set({ live_version_id: id }).where('id', '=', listingId).execute();
  return id;
}

const ask = (listingId: string, userId = 'user_maya') => requestOrgApproval(db, { userId, userName: userId.slice(5), orgId: 'org_acme', listingId, reason: '' });
const queued = async (requestId: string) => {
  const store = StoreOrgStoreSchema.parse(await getOrgStore(db, 'user_rosa', 'org_acme'));
  const request = store.queue.find(r => r.id === requestId);
  if (!request) throw new Error('the request is not in the admin queue');
  return request;
};
const gate = (listingId: string, versionId?: string, userId = 'user_maya') => orgInstallGate(db, userId, 'org_acme', listingId, versionId);

beforeAll(async () => {
  ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
  await bootstrapPlatformOrganizationDatabase(db.kysely as never);
  for (const [org, name] of [['org_acme', 'Acme Studio'], ['org_other', 'Other Works']]) {
    await sql`INSERT INTO organizations (organization_id, name, slug, ai_submission, lifecycle, source_updated_at) VALUES (${org}, ${name}, ${org}, 'members', 'active', now())`.execute(db.executor);
  }
  for (const [org, actor, role] of [['org_acme', 'user_rosa', 'org:admin'], ['org_acme', 'user_maya', 'org:member'], ['org_acme', 'user_ben', 'org:member'], ['org_other', 'user_eve', 'org:member']]) {
    await sql`INSERT INTO organization_memberships (organization_id, actor_id, membership_id, role, state, membership_epoch, source_updated_at) VALUES (${org}, ${actor}, ${`m_${org}_${actor}`}, ${role}, 'active', 1, now())`.execute(db.executor);
  }
}, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

// Codex r7 P0-2. Outcome: an org admin approves exactly the access they were shown.
// Fault: the request kept and showed the first 32 scopes while the approval granted every scope of
// the release, so mail access declared after the 32nd was approved without ever being displayed.
describe('an org approval is for the whole scope set the admin was shown (R-OR-3, R-OR-5)', () => {
  const many = (service: string) => Array.from({ length: 16 }, (_, i) => `list_item_${String(i).padStart(2, '0')}`).map(action => ({ service, action }));
  // 32 harmless scopes are declared first; the mail scope is the 33rd.
  const WIDE: Capability[] = [
    { id: 'notion', actions: many('notion').map(s => s.action) },
    { id: 'linear', actions: many('linear').map(s => s.action) },
    { id: 'gmail', actions: ['send_email'] },
  ];

  it('shows the admin every scope of the requested release, with the release and a digest of the set', async () => {
    await listing('wide-reach', WIDE);
    const request = await queued((await ask('wide-reach')).id);
    expect(request.scopes).toHaveLength(33);
    expect(request.scopes).toContain('gmail.send_email');
    expect(request).toMatchObject({ versionId: 'wide-reach@1', version: '1.0.0', scopesDigest: storeScopeDigest(request.scopes) });
  });

  it('refuses an approval that does not name the release and the scopes shown', async () => {
    const request = await queued((await ask('wide-reach')).id);
    const base = { userId: 'user_rosa', orgId: 'org_acme', requestId: request.id, baseRevision: request.revision, decision: 'approved' as const };
    await expect(decideOrgRequest(db, base)).rejects.toMatchObject({ code: 'invalid_request' });
    // The digest of the 32 scopes an older screen displayed is not the digest of the release.
    await expect(decideOrgRequest(db, { ...base, versionId: 'wide-reach@1', scopesDigest: storeScopeDigest(request.scopes.filter(s => !s.startsWith('gmail.'))) })).rejects.toMatchObject({ code: 'conflict' });
    await expect(decideOrgRequest(db, { ...base, versionId: 'wide-reach@9', scopesDigest: request.scopesDigest })).rejects.toMatchObject({ code: 'conflict' });
    expect((await queued(request.id)).status).toBe('pending');
    expect((await gate('wide-reach')).decision).toBe('approval_required');
  });

  it('refuses a request whose stored scopes are not the whole set of its release', async () => {
    await listing('short-list', WIDE);
    const { id } = await ask('short-list');
    const shown = (await queued(id)).scopes.filter(s => !s.startsWith('gmail.'));
    // A row written with a prefix of the scopes: the admin sees 32 and approves what they see.
    await db.executor.updateTable('org_store_requests').set({ scopes: JSON.stringify(shown) }).where('id', '=', id).execute();
    const request = await queued(id);
    expect(request.scopes).toEqual(shown);
    await expect(decideOrgRequest(db, { userId: 'user_rosa', orgId: 'org_acme', requestId: id, baseRevision: request.revision, decision: 'approved', versionId: 'short-list@1', scopesDigest: request.scopesDigest }))
      .rejects.toMatchObject({ code: 'conflict' });
    expect((await gate('short-list')).decision).toBe('approval_required');
    // Declining needs no scopes.
    expect(await decideOrgRequest(db, { userId: 'user_rosa', orgId: 'org_acme', requestId: id, baseRevision: request.revision, decision: 'declined' })).toMatchObject({ status: 'declined' });
  });

  it('approves the release once the admin answers for the set they were shown', async () => {
    const request = await queued((await ask('wide-reach')).id);
    expect(await decideOrgRequest(db, { userId: 'user_rosa', orgId: 'org_acme', requestId: request.id, baseRevision: request.revision, decision: 'approved', versionId: request.versionId!, scopesDigest: request.scopesDigest }))
      .toMatchObject({ status: 'approved', versionId: 'wide-reach@1' });
    expect((await gate('wide-reach')).decision).toBe('instant');
  });
});

// Codex r7 P1-1. Outcome: what a private or unpublished release can do stays private.
// Fault: the gate checked only membership of the org the caller named, then answered for any
// listing id and any version id with the release's exact scopes: a member of an unrelated org read
// a private listing's access, and a version that was never published could be selected.
describe('the org gate answers only for a release the caller could be served', () => {
  const MAIL: Capability[] = [{ id: 'gmail', actions: ['send_email'] }];

  it('has no answer for a listing the caller cannot see, whichever org they name', async () => {
    await listing('private-notes', MAIL, { visibility: 'link', owner: 'user_ben' });
    await expect(orgInstallGate(db, 'user_eve', 'org_other', 'private-notes')).rejects.toMatchObject({ code: 'not_found' });
    await expect(gate('private-notes')).rejects.toMatchObject({ code: 'not_found' });
    // Its publisher can be served it, so the gate answers them.
    expect(await gate('private-notes', undefined, 'user_ben')).toMatchObject({ decision: 'approval_required', versionId: 'private-notes@1' });
  });

  it('answers members of the listing\'s org for an org-only listing, and nobody else', async () => {
    await listing('acme-only', MAIL, { visibility: 'org' });
    await db.executor.updateTable('store_listings').set({ org_id: 'org_acme' }).where('id', '=', 'acme-only').execute();
    expect((await gate('acme-only')).versionId).toBe('acme-only@1');
    await expect(orgInstallGate(db, 'user_eve', 'org_other', 'acme-only')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('has no answer for a listing that is not live', async () => {
    await listing('still-draft', MAIL, { status: 'draft' });
    await listing('taken-down', MAIL, { status: 'removed' });
    await expect(gate('still-draft')).rejects.toMatchObject({ code: 'not_found' });
    await expect(gate('taken-down')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('judges the live release only: a pending, rejected or superseded version has no answer', async () => {
    await listing('two-step', MAIL);
    const live = await release('two-step', 2, MAIL);
    const rejected = await version('two-step', 3, [{ id: 'stripe', actions: ['create_refund'] }], 'rejected');
    const pending = await version('two-step', 4, [{ id: 'stripe', actions: ['create_refund'] }], 'in_review');
    expect((await gate('two-step', live)).versionId).toBe(live);
    for (const id of [rejected, pending, 'two-step@1']) await expect(gate('two-step', id)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('says what it decided and why, without the release\'s scope list', async () => {
    await listing('plain-mail', MAIL);
    expect(await gate('plain-mail')).toEqual({ decision: 'approval_required', risk: 'broad', reasons: ['gmail'], versionId: 'plain-mail@1' });
  });
});

// Codex r7 P1-2. Outcome: a member blocked on the current release can always get that release in
// front of an admin, and is never told an old approval covers it.
// Fault: one pending request per member and listing, whatever the release. After a broader release
// went live, asking again returned the first release's request; approving it left the new one blocked.
describe('a request is for one release, and a newer release gets its own', () => {
  const V1: Capability[] = [{ id: 'gmail', actions: ['send_email'] }];
  const V2: Capability[] = [{ id: 'gmail', actions: ['send_email', 'list_messages'] }];
  const approve = async (requestId: string) => {
    const shown = await queued(requestId);
    return decideOrgRequest(db, { userId: 'user_rosa', orgId: 'org_acme', requestId, baseRevision: shown.revision, decision: 'approved', versionId: shown.versionId!, scopesDigest: shown.scopesDigest });
  };
  const statusOf = async (id: string) => (await db.executor.selectFrom('org_store_requests').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status;

  it('asking again for the same release returns the same request', async () => {
    await listing('mail-flow', V1);
    const first = await ask('mail-flow');
    expect(first).toEqual({ id: first.id, created: true, versionId: 'mail-flow@1', version: '1.0.0', supersededRequestId: null });
    expect(await ask('mail-flow')).toEqual({ ...first, created: false });
  });

  it('asking after a newer release replaces the old request with one for that release', async () => {
    const [old] = (await getOrgStore(db, 'user_maya', 'org_acme')).queue.filter(r => r.listingId === 'mail-flow');
    const live = await release('mail-flow', 2, V2);
    // Until the member asks again, the queue says the waiting request is for an earlier release.
    expect(await queued(old!.id)).toMatchObject({ versionId: 'mail-flow@1', current: false });
    const next = await ask('mail-flow');
    expect(next).toEqual({ id: expect.not.stringMatching(old!.id), created: true, versionId: live, version: '1.1.0', supersededRequestId: old!.id });
    expect(await statusOf(old!.id)).toBe('expired');
    expect(await queued(next.id)).toMatchObject({ versionId: live, current: true, scopes: ['gmail.list_messages', 'gmail.send_email'] });
    expect(await approve(next.id)).toEqual({ status: 'approved', versionId: live, coversLive: true });
    expect((await gate('mail-flow')).decision).toBe('instant');
  });

  it('requests the exact release a computer is blocked on, and refuses one that is no longer current', async () => {
    await listing('mail-sort', V1);
    const live = await release('mail-sort', 2, V2);
    await expect(requestOrgApproval(db, { userId: 'user_ben', userName: 'ben', orgId: 'org_acme', listingId: 'mail-sort', reason: '', versionId: 'mail-sort@1' })).rejects.toMatchObject({ code: 'conflict' });
    expect(await requestOrgApproval(db, { userId: 'user_ben', userName: 'ben', orgId: 'org_acme', listingId: 'mail-sort', reason: '', versionId: live })).toMatchObject({ created: true, versionId: live });
  });

  it('approving a request for an earlier release says the live release is not covered', async () => {
    await listing('mail-rules', V1);
    const stale = await ask('mail-rules', 'user_ben');
    await release('mail-rules', 2, V2);
    expect(await approve(stale.id)).toEqual({ status: 'approved', versionId: 'mail-rules@1', coversLive: false });
    expect((await gate('mail-rules')).decision).toBe('approval_required');
  });

  it('approving a request for an earlier release never narrows an approval that covers the live one', async () => {
    await listing('mail-tags', V1);
    const stale = await ask('mail-tags', 'user_ben');
    await release('mail-tags', 2, V2);
    // The org's approval already covers the second release (as approving a request for it leaves it).
    await db.executor.insertInto('org_store_listing_approvals').values({ org_id: 'org_acme', listing_id: 'mail-tags', enabled: true, version_id: 'mail-tags@2', reviewed_version_id: 'mail-tags@2', scopes: JSON.stringify(['gmail.list_messages', 'gmail.send_email']) }).execute();
    expect((await gate('mail-tags')).decision).toBe('instant');
    expect(await approve(stale.id)).toEqual({ status: 'approved', versionId: 'mail-tags@1', coversLive: true });
    expect((await gate('mail-tags')).decision).toBe('instant');
  });

  // UI review (8f11780da9). Fault: approving a release replaced the org's approved scopes, so access an
  // admin had approved earlier was dropped and a later release asking for both needed approval again.
  it("an approval adds to what the org already approved instead of replacing it", async () => {
    await listing("files-mail", V1);
    expect((await approve((await ask("files-mail")).id)).status).toBe("approved");
    await release("files-mail", 2, [{ id: "google_drive", actions: ["read_file"] }]);
    expect((await approve((await ask("files-mail")).id)).coversLive).toBe(true);
    await release("files-mail", 3, [{ id: "gmail", actions: ["send_email"] }, { id: "google_drive", actions: ["read_file"] }]);
    expect((await gate("files-mail")).decision).toBe("instant");
  });
});
