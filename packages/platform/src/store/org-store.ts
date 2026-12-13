import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import {
  STORE_SCOPE_SET_MAX,
  STORE_ORG_PENDING_MAX,
  STORE_ORG_REQUEST_TTL_MS,
  StoreError,
  classifyStoreRisk,
  orgInstallDecision,
  storeScopeSet,
  type StoreOrgDecisionResult,
  type StoreOrgGateAnswer,
  type StoreOrgRequestResult,
  type StoreOrgPolicy,
  type StoreOrgStore,
} from '@matrix-os/contracts/store';
import type { PlatformDB } from '../db.js';

/** The most scopes an org keeps approved for one listing across its releases (4 full release sets). */
const APPROVED_SCOPES_MAX = STORE_SCOPE_SET_MAX * 4;

/**
 * swarm-stub: resolveOrgRole from WS-11 (interfaces.md). Reads the Clerk-mirrored
 * organization_memberships table on main: active membership in an active org, admin for org:admin.
 */
async function orgTablesPresent(db: PlatformDB): Promise<boolean> {
  const row = await sql<{ present: boolean }>`SELECT to_regclass('organization_memberships') IS NOT NULL AS present`.execute(db.executor);
  return row.rows[0]?.present === true;
}

export async function resolveOrgRole(db: PlatformDB, userId: string, orgId: string): Promise<'admin' | 'member' | null> {
  // Organizations are bootstrapped by their own module; without them nobody is an org member.
  if (!await orgTablesPresent(db)) return null;
  const row = await sql<{ role: string }>`
    SELECT m.role FROM organization_memberships m JOIN organizations o ON o.organization_id = m.organization_id
    WHERE m.organization_id = ${orgId} AND m.actor_id = ${userId} AND m.state = 'active' AND o.lifecycle = 'active'`.execute(db.executor);
  const role = row.rows[0]?.role;
  return role === undefined ? null : role === 'org:admin' ? 'admin' : 'member';
}

export async function listUserOrgs(db: PlatformDB, userId: string): Promise<{ id: string; name: string; role: 'admin' | 'member' }[]> {
  if (!await orgTablesPresent(db)) return [];
  const rows = await sql<{ organization_id: string; name: string; role: string }>`
    SELECT o.organization_id, o.name, m.role FROM organization_memberships m JOIN organizations o ON o.organization_id = m.organization_id
    WHERE m.actor_id = ${userId} AND m.state = 'active' AND o.lifecycle = 'active' ORDER BY o.name LIMIT 20`.execute(db.executor);
  return rows.rows.map(r => ({ id: r.organization_id, name: r.name, role: r.role === 'org:admin' ? 'admin' as const : 'member' as const }));
}

async function requireRole(db: PlatformDB, userId: string, orgId: string, needAdmin: boolean): Promise<'admin' | 'member'> {
  const role = await resolveOrgRole(db, userId, orgId);
  if (!role || (needAdmin && role !== 'admin')) throw new StoreError('forbidden');
  return role;
}

/**
 * Who may be served a listing (its artifact, and what its release declares), read from the
 * listing's visibility now (a listing that was public and is no longer is not served on the
 * strength of its past):
 * - public: anyone.
 * - link: the publisher only. `store_listings.link_token_hash` is never set and no route accepts a
 *   share token yet, so knowing a listing id is not a share link; when that flow lands, a valid
 *   token is the second way in.
 * - org: the publisher, and current members of the listing's org. An org listing with no org on
 *   record has no members to serve.
 */
export async function mayBeServedListing(db: PlatformDB, listing: { visibility: 'public' | 'org' | 'link'; org_id: string | null; owner_clerk_id: string | null }, userId: string): Promise<boolean> {
  if (listing.visibility === 'public') return true;
  if (listing.owner_clerk_id !== null && listing.owner_clerk_id === userId) return true;
  if (listing.visibility === 'org' && listing.org_id) return (await resolveOrgRole(db, userId, listing.org_id)) !== null;
  return false;
}

/**
 * The release of a listing that `userId` could be served right now, or null: the listing is live,
 * its live version is in state `live`, and the listing is visible to them (mayBeServedListing).
 * The same conditions as an artifact download (openSignedArtifact), so the org store says nothing
 * about a release the caller could not install. Null never tells a private listing from a missing one.
 */
async function entitledLiveRelease(db: PlatformDB, listingId: string, userId: string): Promise<{ versionId: string; version: string; capabilities: unknown } | null> {
  const row = await db.executor.selectFrom('store_listings as l').innerJoin('store_listing_versions as v', 'v.id', 'l.live_version_id').innerJoin('store_publishers as p', 'p.id', 'l.publisher_id')
    .select(['v.id as versionId', 'v.version', 'v.state', 'v.capabilities', 'l.visibility', 'l.org_id', 'p.owner_clerk_id'])
    .where('l.id', '=', listingId).where('l.status', '=', 'live').executeTakeFirst();
  if (!row || row.state !== 'live' || !await mayBeServedListing(db, row, userId)) return null;
  return { versionId: row.versionId, version: row.version, capabilities: row.capabilities };
}

/**
 * What an org, as an org, may be served: a live listing (`l`) that is public, or org-only for that
 * same org. It is what the org's admins can be shown, whoever asks: a link-only listing is its
 * publisher's alone, and another org's listing is that org's, even when the asking member could
 * be served it themself. The rule is read from the listing as it is now, so a listing that turns
 * private or is taken down leaves the org store with its name, its release and its scopes.
 *
 * Every org-store read and write about a listing applies it: asking (requestOrgApproval), the
 * queue and the approved list (getOrgStore), approving (decideOrgRequest) and switching an
 * approval on (setOrgApproval).
 */
function servedToOrg(orgId: string) {
  return sql<boolean>`(l.status = 'live' AND (l.visibility = 'public' OR (l.visibility = 'org' AND l.org_id = ${orgId})))`;
}

/** The live release of a listing the org may be served (servedToOrg), or null. Null never tells a private listing from a missing one. */
async function orgServedLiveRelease(db: PlatformDB, listingId: string, orgId: string): Promise<{ versionId: string; version: string; capabilities: unknown } | null> {
  const row = await db.executor.selectFrom('store_listings as l').innerJoin('store_listing_versions as v', 'v.id', 'l.live_version_id')
    .select(['v.id as versionId', 'v.version', 'v.capabilities']).where('l.id', '=', listingId).where('v.state', '=', 'live').where(servedToOrg(orgId)).executeTakeFirst();
  return row ?? null;
}

/** A stored scope set, whole: a request's and an approval's are both complete, never a prefix. */
function parseScopes(raw: unknown, max = STORE_SCOPE_SET_MAX): string[] {
  const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return Array.isArray(value) ? value.filter((s): s is string => typeof s === 'string').slice(0, max) : [];
}

/**
 * Identifies one scope set, whatever order it is given in. A request carries the digest of the
 * scopes it shows; an approval must echo it, and it must be the digest of the release's whole set
 * (decideOrgRequest).
 */
export function storeScopeDigest(scopes: readonly string[]): string {
  return createHash('sha256').update(`matrix-store-scopes/1\0${JSON.stringify([...new Set(scopes)].sort())}`).digest('hex');
}

function capabilitiesOf(raw: unknown): { id: string; actions: string[] }[] {
  return ((typeof raw === 'string' ? JSON.parse(raw) : raw) ?? []) as { id: string; actions: string[] }[];
}

export async function getOrgStore(db: PlatformDB, userId: string, orgId: string, now = new Date()): Promise<StoreOrgStore> {
  const role = await requireRole(db, userId, orgId, false);
  // Requests expire after 14 days, whether or not their admins remain (deadlock freedom).
  await db.executor.updateTable('org_store_requests').set({ status: 'expired', revision: sql`revision + 1` })
    .where('org_id', '=', orgId).where('status', '=', 'pending').where('created_at', '<', new Date(now.getTime() - STORE_ORG_REQUEST_TTL_MS).toISOString()).execute();
  const org = (await sql<{ name: string }>`SELECT name FROM organizations WHERE organization_id = ${orgId}`.execute(db.executor)).rows[0];
  const members = await sql<{ n: number }>`SELECT count(*)::integer AS n FROM organization_memberships WHERE organization_id = ${orgId} AND state = 'active'`.execute(db.executor);
  const policy = await db.executor.selectFrom('org_store_policies').selectAll().where('org_id', '=', orgId).executeTakeFirst();
  let queueQuery = db.executor.selectFrom('org_store_requests as r').innerJoin('store_listings as l', 'l.id', 'r.listing_id')
    .leftJoin('store_listing_versions as v', join => join.onRef('v.id', '=', 'r.version_id').onRef('v.listing_id', '=', 'r.listing_id'))
    .select(['r.id', 'r.listing_id', 'l.name', 'l.live_version_id', 'r.requester_name', 'r.requester_clerk_id', 'r.reason', 'r.scopes', 'r.status', 'r.revision', 'r.created_at', 'v.id as version_id', 'v.version'])
    // Only listings the org may be served: a request for anything else is not shown to anyone here.
    .where('r.org_id', '=', orgId).where('r.status', '=', 'pending').where(servedToOrg(orgId));
  if (role !== 'admin') queueQuery = queueQuery.where('r.requester_clerk_id', '=', userId);
  const queue = await queueQuery.orderBy('r.created_at', 'asc').limit(20).execute();
  const approved = await db.executor.selectFrom('org_store_listing_approvals as a').innerJoin('store_listings as l', 'l.id', 'a.listing_id')
    // Only approvals an admin gave by deciding a request: an unreviewed row is not one, on or off.
    .select(['a.listing_id', 'l.name', 'a.enabled', 'a.revision']).where('a.org_id', '=', orgId).where(servedToOrg(orgId)).where(reviewedApproval('a')).orderBy('l.name').limit(100).execute();
  return {
    org: { id: orgId, name: org?.name ?? orgId }, role, memberCount: members.rows[0]?.n ?? 0,
    policy: policy?.install_policy ?? 'low_risk_instant', policyRevision: policy?.revision ?? 1,
    queue: queue.map(r => {
      const scopes = parseScopes(r.scopes);
      return { id: r.id, listingId: r.listing_id, listingName: r.name, requester: r.requester_name || 'A member', reason: r.reason,
        versionId: r.version_id, version: r.version, scopes, scopesDigest: storeScopeDigest(scopes),
        current: r.version_id !== null && r.version_id === r.live_version_id, status: r.status, revision: r.revision, createdAt: r.created_at };
    }),
    approved: approved.map(a => ({ listingId: a.listing_id, name: a.name, enabled: a.enabled, revision: a.revision })),
  };
}

/** Policy changes are admin-only and revision-checked in the write (R-OR-2). */
export async function setOrgPolicy(db: PlatformDB, userId: string, orgId: string, policy: StoreOrgPolicy, baseRevision: number): Promise<number> {
  await requireRole(db, userId, orgId, true);
  return db.transaction(async trx => {
    await trx.executor.insertInto('org_store_policies').values({ org_id: orgId }).onConflict(oc => oc.column('org_id').doNothing()).execute();
    const row = await trx.executor.updateTable('org_store_policies').set({ install_policy: policy, revision: sql`revision + 1` })
      .where('org_id', '=', orgId).where('revision', '=', baseRevision).returning('revision').executeTakeFirst();
    if (!row) throw new StoreError('conflict');
    return row.revision;
  });
}

/** Serializes an org's requests and decisions: held to the end of the transaction. */
async function lockOrgStore(trx: PlatformDB, orgId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`org-store:${orgId}`}, 0))`.execute(trx.executor);
}

/**
 * A member asks their org to approve a listing's live release (R-OR-5). A request is for one
 * release: a member has at most one pending request per listing and release, and asking again for
 * the same release returns it (`created: false`). More than 200 pending per org is `busy`.
 *
 * When a newer release is live, asking makes a request for that release. The org's pending requests
 * for the listing's other releases, from any member, are marked `expired` in the same transaction:
 * nobody can install those releases any more, and approving them would not let the live one in.
 * `supersededRequestId` is the caller's own request that was replaced.
 *
 * `versionId` names the release the member is blocked on (an update on their computer). It must be
 * the live release, else `conflict`: the request would be for something other than what they saw.
 */
export async function requestOrgApproval(db: PlatformDB, input: { userId: string; userName: string; orgId: string; listingId: string; reason: string; versionId?: string; now?: Date }): Promise<StoreOrgRequestResult> {
  await requireRole(db, input.userId, input.orgId, false);
  return db.transaction(async trx => {
    await lockOrgStore(trx, input.orgId);
    // Only a release the org's admins can be shown can be asked about (servedToOrg). The member is
    // in the org, so they can be served it too.
    const live = await orgServedLiveRelease(trx, input.listingId, input.orgId);
    if (!live) throw new StoreError('not_found');
    if (input.versionId !== undefined && input.versionId !== live.versionId) throw new StoreError('conflict');
    const now = (input.now ?? new Date()).toISOString();
    const answer = { versionId: live.versionId, version: live.version };
    const mine = await trx.executor.selectFrom('org_store_requests').select(['id', 'version_id']).where('org_id', '=', input.orgId)
      .where('requester_clerk_id', '=', input.userId).where('listing_id', '=', input.listingId).where('status', '=', 'pending').executeTakeFirst();
    if (mine?.version_id === live.versionId) return { id: mine.id, created: false, ...answer, supersededRequestId: null };
    await trx.executor.updateTable('org_store_requests').set({ status: 'expired', decided_at: now, revision: sql`revision + 1` })
      .where('org_id', '=', input.orgId).where('listing_id', '=', input.listingId).where('status', '=', 'pending')
      .where(sql<boolean>`version_id IS DISTINCT FROM ${live.versionId}`).execute();
    const pending = await sql<{ n: number }>`SELECT count(*)::integer AS n FROM org_store_requests WHERE org_id = ${input.orgId} AND status = 'pending'`.execute(trx.executor);
    if ((pending.rows[0]?.n ?? 0) >= STORE_ORG_PENDING_MAX) throw new StoreError('busy');
    // Everything the release declares: the admin is shown all of it (never a prefix).
    const scopes = storeScopeSet(capabilitiesOf(live.capabilities));
    const id = randomUUID();
    await trx.executor.insertInto('org_store_requests').values({
      id, org_id: input.orgId, requester_clerk_id: input.userId, requester_name: input.userName.slice(0, 80), listing_id: input.listingId,
      reason: input.reason, scopes: JSON.stringify(scopes), decided_by: null, created_at: now, decided_at: null,
      // The release the member is asking about: an approval is for this one, whatever is live when it is decided.
      version_id: live.versionId,
    }).execute();
    return { id, created: true, ...answer, supersededRequestId: mine?.id ?? null };
  });
}

/**
 * A row of `org_store_listing_approvals` (named `alias` in the query) that an admin gave by
 * deciding a request: decideOrgRequest alone writes `reviewed_version_id`, with the release and the
 * scopes that were shown. Anything else is no approval, whatever it stores: a row from before
 * approvals needed a request (the old toggle wrote the live release's scopes unseen), or one whose
 * release was changed since by code that does not record the review. The gate, the approved list,
 * the toggle and a later decision all read approvals through this rule.
 */
function reviewedApproval(alias: string) {
  return sql<boolean>`(${sql.ref(`${alias}.reviewed_version_id`)} IS NOT NULL AND ${sql.ref(`${alias}.reviewed_version_id`)} = ${sql.ref(`${alias}.version_id`)})`;
}

/**
 * Whether the org's approval lets a release with these capabilities in: there is an approval row
 * an admin reviewed (reviewedApproval), it is on, and it holds every scope the release declares
 * (all of none, for a release that declares nothing). The one rule for the gate and for what a
 * decision reports (`coversLive`).
 */
async function approvalCovers(db: PlatformDB, orgId: string, listingId: string, capabilities: { id: string; actions: string[] }[]): Promise<boolean> {
  const approval = await db.executor.selectFrom('org_store_listing_approvals as a').select(['a.enabled', 'a.scopes'])
    .where('a.org_id', '=', orgId).where('a.listing_id', '=', listingId).where(reviewedApproval('a')).executeTakeFirst();
  if (approval?.enabled !== true) return false;
  const covered = new Set(parseScopes(approval.scopes, APPROVED_SCOPES_MAX));
  return storeScopeSet(capabilities).every(scope => covered.has(scope));
}

/**
 * An admin decision is applied exactly once with the request status and, on approval, the approval
 * row (R-OR-4/R-OR-5).
 *
 * An approval is for the release the request was made for and for exactly the scopes the admin was
 * shown. The admin's answer names both (`versionId`, `scopesDigest`); without them it is
 * `invalid_request`. It is `conflict`, and nothing changes, unless all of these are one set:
 * - the scopes the request stores (what the queue displays),
 * - the scopes the admin answered for (the digest),
 * - everything the release declares.
 * So no scope is approved that was not displayed. A request that names no release (from before
 * requests did) cannot be approved. A release published since the request is not what the admin
 * was shown: the gate judges it against these scopes, and `coversLive` in the answer says whether
 * the live release is let in. An approval that is on and already covers the reviewed release is
 * left as it is, so approving a request for an earlier release never takes access away from a
 * later one that was approved since.
 *
 * The approved set only grows by approvals and is capped at 512 scopes per listing (4 full release
 * sets). An approval that would pass the cap is `too_large` and changes nothing: the request stays
 * pending and no approved access is dropped to make room. The admin resets by switching the
 * listing's approval off and approving again, which keeps the reviewed release's set alone.
 */
export async function decideOrgRequest(db: PlatformDB, input: { userId: string; orgId: string; requestId: string; baseRevision: number; decision: 'approved' | 'declined'; versionId?: string; scopesDigest?: string; now?: Date }): Promise<StoreOrgDecisionResult> {
  await requireRole(db, input.userId, input.orgId, true);
  if (input.decision === 'approved' && (input.versionId === undefined || input.scopesDigest === undefined)) throw new StoreError('invalid_request');
  return db.transaction(async trx => {
    await lockOrgStore(trx, input.orgId);
    const updated = await trx.executor.updateTable('org_store_requests')
      .set({ status: input.decision, decided_by: input.userId, decided_at: (input.now ?? new Date()).toISOString(), revision: sql`revision + 1` })
      .where('id', '=', input.requestId).where('org_id', '=', input.orgId).where('status', '=', 'pending').where('revision', '=', input.baseRevision)
      .returning(['listing_id', 'version_id', 'scopes']).executeTakeFirst();
    if (!updated) throw new StoreError('conflict');
    if (input.decision === 'declined') return { status: input.decision, versionId: updated.version_id, coversLive: false };
    // What the org cannot be served now, its admins were not shown now: nothing to approve.
    const served = await trx.executor.selectFrom('store_listings as l').select('l.id').where('l.id', '=', updated.listing_id).where(servedToOrg(input.orgId)).executeTakeFirst();
    if (!served) throw new StoreError('conflict');
    const reviewed = updated.version_id === null ? undefined : await trx.executor.selectFrom('store_listing_versions').select(['id', 'capabilities'])
      .where('id', '=', updated.version_id).where('listing_id', '=', updated.listing_id).executeTakeFirst();
    if (!reviewed || reviewed.id !== input.versionId) throw new StoreError('conflict');
    const declared = storeScopeSet(capabilitiesOf(reviewed.capabilities));
    if (declared.length > STORE_SCOPE_SET_MAX) throw new StoreError('conflict');
    const digest = storeScopeDigest(declared);
    if (digest !== input.scopesDigest || digest !== storeScopeDigest(parseScopes(updated.scopes))) throw new StoreError('conflict');
    // An unreviewed row is read as no approval: none of its scopes carry into this one.
    const existing = await trx.executor.selectFrom('org_store_listing_approvals as a').select(['a.enabled', 'a.scopes'])
      .where('a.org_id', '=', input.orgId).where('a.listing_id', '=', updated.listing_id).where(reviewedApproval('a')).forUpdate().executeTakeFirst();
    const approved = new Set(existing?.enabled === true ? parseScopes(existing.scopes, APPROVED_SCOPES_MAX) : []);
    // Written whenever the org has no approval that is on, whatever the release declares (a release
    // with no scopes still needs the row: the gate lets nothing in without one), and whenever the
    // release adds a scope.
    if (existing?.enabled !== true || !declared.every(scope => approved.has(scope))) {
      // An approval adds this release's set to what the org already approved; it never drops earlier
      // approved access. Bounded: a union past the cap is refused (`too_large`) and the transaction
      // rolls back, so the request stays pending and the approval is as it was. Dropping approved
      // access is an admin's explicit act: switch the approval off (setOrgApproval), then approve.
      const merged = [...new Set([...approved, ...declared])].sort();
      if (merged.length > APPROVED_SCOPES_MAX) throw new StoreError('too_large');
      const scopes = JSON.stringify(merged);
      await trx.executor.insertInto('org_store_listing_approvals').values({ org_id: input.orgId, listing_id: updated.listing_id, enabled: true, version_id: reviewed.id, reviewed_version_id: reviewed.id, scopes })
        .onConflict(oc => oc.columns(['org_id', 'listing_id']).doUpdateSet({ enabled: true, version_id: reviewed.id, reviewed_version_id: reviewed.id, scopes, revision: sql`org_store_listing_approvals.revision + 1` })).execute();
    }
    const live = await trx.executor.selectFrom('store_listings as l').innerJoin('store_listing_versions as v', 'v.id', 'l.live_version_id')
      .select('v.capabilities').where('l.id', '=', updated.listing_id).where('l.status', '=', 'live').executeTakeFirst();
    // Read back with the gate's own rule, from the row as it now is.
    const coversLive = live !== undefined && await approvalCovers(trx, input.orgId, updated.listing_id, capabilitiesOf(live.capabilities));
    return { status: input.decision, versionId: reviewed.id, coversLive };
  });
}

/**
 * An admin turns a listing's approval off, or back on. It only switches an approval that an admin
 * gave by approving a request (decideOrgRequest), which is where the scopes were shown: the row
 * keeps the release and the scopes that were reviewed, and switching it on restores exactly those.
 *
 * It never creates an approval. A listing with no approval, on or off, is `conflict` and nothing
 * is stored, so no scope set is captured for a later switch on. So is switching on a row that
 * names no reviewed release (from before approvals did). The first approval of a listing, and
 * access a newer release adds, go through a request.
 *
 * `baseRevision` is the revision of the row the admin was shown (getOrgStore `approved`). Switching
 * on always needs it (`invalid_request` without): the row must still be the one they saw, or it is
 * `conflict` and they review the current row first, so a list that predates another admin's
 * revocation cannot undo it. Switching off takes access away and is allowed without one (a
 * computer from before the revision was sent can still revoke); when given, it is checked too.
 * The check is in the UPDATE itself, under the org lock. Returns the row's new revision.
 */
export async function setOrgApproval(db: PlatformDB, userId: string, orgId: string, listingId: string, enabled: boolean, baseRevision?: number): Promise<number> {
  await requireRole(db, userId, orgId, true);
  if (enabled && baseRevision === undefined) throw new StoreError('invalid_request');
  return db.transaction(async trx => {
    await lockOrgStore(trx, orgId);
    let update = trx.executor.updateTable('org_store_listing_approvals').set({ enabled, revision: sql`revision + 1` })
      .where('org_id', '=', orgId).where('listing_id', '=', listingId);
    if (baseRevision !== undefined) update = update.where('revision', '=', baseRevision);
    // Switching on needs a listing the org may be served now; switching off is always allowed.
    if (enabled) update = update.where(reviewedApproval('org_store_listing_approvals'))
      .where(sql<boolean>`EXISTS (SELECT 1 FROM store_listings l WHERE l.id = org_store_listing_approvals.listing_id AND ${servedToOrg(orgId)})`);
    const switched = await update.returning('revision').executeTakeFirst();
    if (!switched) throw new StoreError('conflict');
    return switched.revision;
  });
}

/**
 * The install gate for a member (S-C1): instant, or approval_required with the reasons.
 * It judges the listing's live release and says which. The computer may name the release it holds
 * (`versionId`): any release but the live one has no answer (`not_found`), like a download, so a
 * version that was never published, or no longer is, cannot be asked about. A listing the caller
 * could not be served (entitledLiveRelease) has no answer either.
 *
 * An approval counts only when it is on and covers every scope the release declares (R-OR-3): a
 * release that asks for more than the admin reviewed is not approved by the earlier decision. The
 * answer carries the decision, not the release's scope list: the computer does not need it.
 *
 * A computer that grants from its own copy of a release (a bundled Made by Matrix starter, whose
 * access comes from the host bundle's catalog) also names the scope set it is about to grant
 * (`scopesDigest`). A release stored here with any other set is not the one it holds: `conflict`,
 * before any decision, so an approval is never read as covering access this gate did not judge.
 * The answer then repeats the digest it judged, which is how the computer knows it was compared.
 */
export async function orgInstallGate(db: PlatformDB, userId: string, orgId: string, listingId: string, versionId?: string, scopesDigest?: string): Promise<StoreOrgGateAnswer> {
  await requireRole(db, userId, orgId, false);
  const release = await entitledLiveRelease(db, listingId, userId);
  if (!release || (versionId !== undefined && versionId !== release.versionId)) throw new StoreError('not_found');
  const capabilities = capabilitiesOf(release.capabilities);
  const judged = scopesDigest === undefined ? undefined : storeScopeDigest(storeScopeSet(capabilities));
  if (judged !== scopesDigest) throw new StoreError('conflict');
  const { risk, reasons } = classifyStoreRisk(capabilities);
  const policy = (await db.executor.selectFrom('org_store_policies').select('install_policy').where('org_id', '=', orgId).executeTakeFirst())?.install_policy ?? 'low_risk_instant';
  const approved = await approvalCovers(db, orgId, listingId, capabilities);
  return { decision: orgInstallDecision(policy, risk, approved), risk, reasons, versionId: release.versionId, ...(judged === undefined ? {} : { scopesDigest: judged }) };
}
