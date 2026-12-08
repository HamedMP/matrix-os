import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { STORE_ARTIFACT_JSON_MAX_BYTES, STORE_ARTIFACT_LIMITS, STORE_ARTIFACT_MAX_BYTES, StoreArtifactSchema, StoreError, isReservedStoreSlug, type StoreArtifact, type StoreCheckId, type StorePublisherListing, type StoreSubmission } from '@matrix-os/contracts/store';
import type { PlatformDB } from '../db.js';
import { readArtifactBody, tryLockStoreArtifact, type StoreArtifactStore } from './artifact-store.js';
import { resolveOrgRole } from './org-store.js';
import { recordStoreDelivery } from './ratings-repository.js';
import type { StoreSigner } from './signing.js';

export function decodeArtifact(bytes: Uint8Array): StoreArtifact {
  if (bytes.length > STORE_ARTIFACT_JSON_MAX_BYTES) throw new StoreError('too_large');
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(bytes).toString('utf8')); }
  catch (error) { throw new StoreError('invalid_request', error); }
  const artifact = StoreArtifactSchema.safeParse(parsed);
  if (!artifact.success) throw new StoreError('invalid_request', artifact.error);
  return artifact.data;
}

function nextVersion(previous: string | undefined): string {
  if (!previous) return '1.0.0';
  const [major = 1, minor = 0] = previous.split('.').map(Number);
  return `${major}.${minor + 1}.0`;
}

type SubmissionResult = { listingId: string; versionId: string; version: string; reviewRequired: boolean };

/**
 * What a computer may ask for when it submits. Org-only and link-only stay in the contract and are
 * refused here: a listing has no org on record and no link token yet, so only its publisher could
 * download it (mayDownloadArtifact), and it would read as published while nobody can install it.
 * Add a value here only together with the recipient's detail and install path.
 */
const SUBMITTABLE_VISIBILITY: readonly StoreSubmission['visibility'][] = ['public'];

export function requireSubmittableVisibility(visibility: StoreSubmission['visibility']): void {
  if (!SUBMITTABLE_VISIBILITY.includes(visibility)) throw new StoreError('invalid_request');
}

/**
 * Whether a listing takes a new version, from what is on record: a removed listing and a listing
 * with a pending version refuse (`conflict`), 200 versions is the limit (`busy`), and a request id
 * already accepted is answered with that version (`replay`). It writes nothing. It runs before the
 * upload (so a refused submission stores no object) and again under the listing row lock (the
 * decision that counts). A listing that does not exist yet takes its first version.
 */
async function acceptSubmission(db: PlatformDB, listingId: string, requestId: string | undefined) {
  const listing = await db.executor.selectFrom('store_listings').select('status').where('id', '=', listingId).executeTakeFirst();
  if (listing?.status === 'removed') throw new StoreError('conflict');
  const readVersions = () => db.executor.selectFrom('store_listing_versions').select(['version', 'capabilities', 'state']).where('listing_id', '=', listingId).orderBy('submitted_at', 'desc').execute();
  if (requestId) {
    const accepted = await db.executor.selectFrom('store_listing_versions').select(['id', 'version', 'review_required'])
      .where('listing_id', '=', listingId).where(sql<boolean>`manifest->>'requestId' = ${requestId}`).executeTakeFirst();
    if (accepted) return { replay: { listingId, versionId: accepted.id, version: accepted.version, reviewRequired: accepted.review_required } satisfies SubmissionResult, versions: [] as Awaited<ReturnType<typeof readVersions>> };
  }
  const versions = await readVersions();
  if (versions.some(v => v.state === 'checks' || v.state === 'in_review')) throw new StoreError('conflict');
  if (versions.length >= 200) throw new StoreError('busy');
  return { replay: null, versions };
}

/**
 * R-RV-1/R-RV-2: decides from the record whether the submission can be accepted, then stores the
 * artifact by sha256 under a digest lock shared with the orphan sweep. The same transaction
 * records the publisher, listing and new version in `checks` after deciding again under the
 * listing row lock. Two
 * submissions racing past the first decision can leave one unreferenced object; the orphan sweep
 * (sweepOrphanArtifacts) removes it. Human review is required for a public listing's first live
 * version and for any version that adds capabilities.
 */
export async function submitStoreVersion(db: PlatformDB, artifacts: StoreArtifactStore, input: { ownerId: string; handle: string; submission: StoreSubmission; now?: Date }): Promise<SubmissionResult> {
  const bytes = Buffer.from(input.submission.artifact.base64, 'base64');
  if (createHash('sha256').update(bytes).digest('hex') !== input.submission.artifact.sha256) throw new StoreError('invalid_request');
  const artifact = decodeArtifact(bytes);
  let totalBytes = 0;
  for (const file of artifact.files) {
    const size = Buffer.byteLength(file.base64, 'base64');
    totalBytes += size;
    if (size > STORE_ARTIFACT_LIMITS.maxFileBytes || totalBytes > STORE_ARTIFACT_MAX_BYTES) throw new StoreError('too_large');
  }
  const s = input.submission;
  // No computer would install it (isReservedStoreSlug): refused before anything is stored. The
  // computer's publish list names the reason, so its owner renames the app first.
  if (isReservedStoreSlug(s.appSlug)) throw new StoreError('invalid_request');
  const publisherId =`person:${createHash('sha256').update(input.ownerId).digest('hex').slice(0, 24)}`;
  const listingId = `${publisherId.slice(7, 19)}:${s.appSlug}`;
  const early = await acceptSubmission(db, listingId, s.requestId);
  if (early.replay) return early.replay;
  const now = (input.now ?? new Date()).toISOString();
  return db.transaction(async trx => {
    // Hold only the digest lock during the bounded object write. A contending caller can retry.
    if (!await tryLockStoreArtifact(trx, s.artifact.sha256)) throw new StoreError('busy');
    await artifacts.put(s.artifact.sha256, bytes);
    await trx.executor.insertInto('store_publishers').values({ id: publisherId, owner_clerk_id: input.ownerId, display_name: input.handle, kind: 'person', org_id: null, created_at: now })
      .onConflict(oc => oc.column('id').doNothing()).execute();
    const capabilities = s.listing.integrations.map(i => ({ id: i.service, name: i.name, optional: !i.required, actions: i.actions }));
    // A new listing starts as a hidden draft. An existing listing is not touched here: the pending
    // version carries its own details and capabilities, applied only when it goes live (goLive).
    await trx.executor.insertInto('store_listings').values({
      id: listingId, publisher_id: publisherId, slug: s.appSlug, name: s.listing.name, tagline: s.listing.tagline,
      description: s.listing.about || s.listing.tagline, category: s.listing.category, icon: JSON.stringify({ type: 'system', slug: 'app' }),
      accent: null, works_with: '[]', works_with_names: '', highlights: '[]',
      visibility: 'link', org_id: null, link_token_hash: null, status: 'draft', live_version_id: null, published_at: null, created_at: now, updated_at: now,
    }).onConflict(oc => oc.column('id').doNothing()).execute();
    // The listing row lock serializes submissions per listing, so the decision below cannot race an
    // insert. A retry of an accepted submission (its reply was lost) returns that version.
    await trx.executor.selectFrom('store_listings').select('id').where('id', '=', listingId).forUpdate().executeTakeFirstOrThrow();
    const { replay, versions } = await acceptSubmission(trx, listingId, s.requestId);
    if (replay) return replay;
    const live = versions.find(v => v.state === 'live');
    const liveCaps = new Set(((typeof live?.capabilities === 'string' ? JSON.parse(live.capabilities) : live?.capabilities) as { id: string; actions: string[] }[] | undefined ?? []).flatMap(c => c.actions.map(a => `${c.id}.${a}`)));
    const grows = capabilities.some(c => c.actions.some(a => !liveCaps.has(`${c.id}.${a}`)));
    // Public needs a human review until a public version of this listing was actually approved:
    // going live as a link first, then switching to public, does not skip it.
    const publicApproval = await sql<{ n: number }>`SELECT count(*)::integer AS n FROM store_reviews r JOIN store_listing_versions v ON v.id = r.version_id
      WHERE v.listing_id = ${listingId} AND r.decision = 'approved' AND v.manifest->>'visibility' = 'public'`.execute(trx.executor);
    const reviewRequired = (s.visibility === 'public' && (publicApproval.rows[0]?.n ?? 0) === 0) || (live !== undefined && grows);
    const version = nextVersion(versions[0]?.version);
    const versionId = randomUUID();
    await trx.executor.insertInto('store_listing_versions').values({
      id: versionId, listing_id: listingId, version, risk: 'low', capabilities: JSON.stringify(capabilities),
      manifest: JSON.stringify({ name: s.listing.name, tagline: s.listing.tagline, description: s.listing.about || s.listing.tagline, category: s.listing.category, visibility: s.visibility, ...(s.requestId ? { requestId: s.requestId } : {}) }),
      min_matrix_version: s.minMatrixVersion ?? null, artifact_sha256: s.artifact.sha256, artifact_bytes: bytes.length, signature: null, signing_key_id: null,
      scrub_summary: JSON.stringify(s.scrubSummary), release_notes: null, state: 'checks', review_required: reviewRequired,
      // Recorded off whatever was sent: nothing delivers an update automatically yet, and a version
      // on record as opted in would start receiving them when delivery ships. Store `s.autoUpdate`
      // together with that delivery.
      auto_update: false, submitted_at: now, decided_at: null,
    }).execute();
    // Recency only (no listing details change): the creator's list shows the submitted listing first,
    // so its timeline is found even with more listings than the list holds.
    await trx.executor.updateTable('store_listings').set({ updated_at: now }).where('id', '=', listingId).execute();
    return { listingId, versionId, version, reviewRequired };
  });
}

export async function listPublisherListings(db: PlatformDB, ownerId: string): Promise<StorePublisherListing[]> {
  const listings = await db.executor.selectFrom('store_listings as l').innerJoin('store_publishers as p', 'p.id', 'l.publisher_id')
    .select(['l.id', 'l.slug', 'l.name', 'l.visibility', 'l.status', 'l.install_count', 'l.rating_sum', 'l.rating_count'])
    .where('p.owner_clerk_id', '=', ownerId).orderBy('l.updated_at', 'desc').limit(50).execute();
  const result: StorePublisherListing[] = [];
  for (const l of listings) {
    const v = await db.executor.selectFrom('store_listing_versions').selectAll().where('listing_id', '=', l.id).orderBy('submitted_at', 'desc').limit(1).executeTakeFirst();
    const checks = v ? await db.executor.selectFrom('store_checks').select(['check_id', 'status', 'detail_code']).where('version_id', '=', v.id).orderBy('check_id').execute() : [];
    const review = v ? await db.executor.selectFrom('store_reviews').select(['decision', 'rule_id', 'message']).where('version_id', '=', v.id).orderBy('created_at', 'desc').limit(1).executeTakeFirst() : undefined;
    result.push({
      listingId: l.id, slug: l.slug, name: l.name, visibility: l.visibility, status: l.status, installCount: l.install_count,
      rating: { average: l.rating_count ? Math.round((l.rating_sum / l.rating_count) * 10) / 10 : 0, count: l.rating_count },
      latest: v ? {
        versionId: v.id, version: v.version, state: v.state, reviewRequired: v.review_required, submittedAt: v.submitted_at, decidedAt: v.decided_at,
        checks: checks.map(c => ({ checkId: c.check_id as StoreCheckId, status: c.status, detail: c.detail_code })),
        review: review ? { decision: review.decision, ruleId: review.rule_id, message: review.message } : null,
      } : null,
    });
  }
  return result;
}

/**
 * The operator queue shows what an approval will publish: the pending version's own details
 * (`pending`), next to what is live now (`live`, null for a first submission).
 */
export async function reviewQueue(db: PlatformDB, limit = 20) {
  const rows = await db.executor.selectFrom('store_listing_versions as v').innerJoin('store_listings as l', 'l.id', 'v.listing_id')
    .select(['v.id as versionId', 'v.version', 'v.revision', 'v.submitted_at as submittedAt', 'v.capabilities', 'v.manifest', 'l.id as listingId', 'l.name', 'l.visibility', 'l.live_version_id'])
    .where('v.state', '=', 'in_review').orderBy('v.submitted_at', 'asc').limit(limit).execute();
  return rows.map(({ manifest, name, visibility, live_version_id, ...row }) => {
    const details = (typeof manifest === 'string' ? JSON.parse(manifest) : manifest) as { name?: string; tagline?: string; category?: string; visibility?: string };
    return {
      ...row,
      pending: { name: details.name ?? name, tagline: details.tagline ?? null, category: details.category ?? null, visibility: details.visibility ?? visibility },
      live: live_version_id ? { name, visibility } : null,
    };
  });
}

/**
 * A review decision is one transition under a revision check: the version state, the listing's
 * live pointer and the review row commit together (R-RV-2).
 */
export async function decideStoreReview(db: PlatformDB, input: { versionId: string; baseRevision: number; reviewerId: string; decision: 'approved' | 'rejected' | 'changes_requested'; ruleId: string | null; message: string; signer: StoreSigner | null; now?: Date }): Promise<{ state: string }> {
  const now = (input.now ?? new Date()).toISOString();
  const signerUnavailable = input.decision === 'approved' && !input.signer;
  const result = await db.transaction(async trx => {
    const state = signerUnavailable ? 'in_review' : input.decision === 'approved' ? 'live' : 'rejected';
    const updated = await trx.executor.updateTable('store_listing_versions')
      .set({ state, ...(signerUnavailable ? {} : { decided_at: now }), revision: sql`revision + 1` })
      .where('id', '=', input.versionId).where('state', '=', 'in_review').where('revision', '=', input.baseRevision)
      .returning(['listing_id']).executeTakeFirst();
    if (!updated) throw new StoreError('conflict');
    if (signerUnavailable) {
      const check = { status: 'skipped' as const, detail_code: 'signer_unavailable', ran_at: now };
      await trx.executor.insertInto('store_checks').values({ version_id: input.versionId, check_id: 'signer', ...check })
        .onConflict(oc => oc.columns(['version_id', 'check_id']).doUpdateSet(check)).execute();
      return { state };
    }
    await trx.executor.insertInto('store_reviews').values({ id: randomUUID(), version_id: input.versionId, reviewer_id: input.reviewerId, decision: input.decision, rule_id: input.ruleId, message: input.message, created_at: now }).execute();
    if (state === 'live') {
      if (!await goLive(trx, updated.listing_id, input.versionId, now)) throw new StoreError('conflict');
      await trx.executor.updateTable('store_checks').set({ status: 'passed', detail_code: 'signer_available', ran_at: now })
        .where('version_id', '=', input.versionId).where('check_id', '=', 'signer').execute();
    }
    return { state };
  });
  if (signerUnavailable) throw new StoreError('unavailable');
  return result;
}

/**
 * Points the listing at its new live version and applies that version's details, capabilities and
 * visibility. A removed listing is never revived (returns false). Older live versions are
 * superseded, never deleted. A community listing under a reserved name (isReservedStoreSlug,
 * accepted before submission refused those) is never promoted either: no computer installs it.
 */
export async function goLive(trx: PlatformDB, listingId: string, versionId: string, now: string): Promise<boolean> {
  const listing = await trx.executor.selectFrom('store_listings').select(['slug', 'first_party']).where('id', '=', listingId).executeTakeFirst();
  if (!listing || (!listing.first_party && isReservedStoreSlug(listing.slug))) return false;
  const version = await trx.executor.selectFrom('store_listing_versions').select(['manifest', 'capabilities']).where('id', '=', versionId).executeTakeFirstOrThrow();
  const details = (typeof version.manifest === 'string' ? JSON.parse(version.manifest) : version.manifest) as { name?: string; tagline?: string; description?: string; category?: string; visibility?: 'public' | 'org' | 'link' };
  const caps = (typeof version.capabilities === 'string' ? JSON.parse(version.capabilities) : version.capabilities) as { name: string }[];
  const updated = await trx.executor.updateTable('store_listings').set({
    status: 'live', live_version_id: versionId, published_at: sql`coalesce(published_at, ${now})`, updated_at: now, revision: sql`revision + 1`,
    works_with: JSON.stringify(caps), works_with_names: caps.map(c => c.name).join(' '),
    ...(details.name ? { name: details.name } : {}), ...(details.tagline ? { tagline: details.tagline } : {}),
    ...(details.description ? { description: details.description } : {}), ...(details.category ? { category: details.category } : {}),
    ...(details.visibility ? { visibility: details.visibility } : {}),
  }).where('id', '=', listingId).where('status', '<>', 'removed').returning('id').executeTakeFirst();
  if (!updated) return false;
  await trx.executor.updateTable('store_listing_versions').set({ state: 'withdrawn' }).where('listing_id', '=', listingId).where('state', '=', 'live').where('id', '<>', versionId).execute();
  return true;
}

/**
 * Who may download a listing's artifact, read from the listing's visibility now (a listing that
 * was public and is no longer is not served on the strength of its past):
 * - public: anyone.
 * - link: the publisher only. `store_listings.link_token_hash` is never set and no route accepts a
 *   share token yet, so knowing a listing id is not a share link; when that flow lands, a valid
 *   token is the second way in.
 * - org: the publisher, and current members of the listing's org. An org listing with no org on
 *   record has no members to serve.
 */
async function mayDownloadArtifact(db: PlatformDB, listing: { visibility: 'public' | 'org' | 'link'; org_id: string | null; owner_clerk_id: string | null }, userId: string): Promise<boolean> {
  if (listing.visibility === 'public') return true;
  if (listing.owner_clerk_id !== null && listing.owner_clerk_id === userId) return true;
  if (listing.visibility === 'org' && listing.org_id) return (await resolveOrgRole(db, userId, listing.org_id)) !== null;
  return false;
}

/**
 * A live version's artifact for a computer to install (R-IN-9b), signed over its live review state.
 * Only a `live` listing the caller is entitled to is served; anything else is not_found, so a
 * listing id alone never proves a private listing exists. `ownerId` is the machine's owner.
 * This is the delivery point: with `delivery` (the computer being served), the delivery is on
 * record before the bytes are returned, which is what lets that computer confirm an install later
 * (recordStoreInstall). An artifact that cannot be recorded as delivered is not served.
 *
 * The artifact comes back as a stream (`bytes`), opened and not yet read: the download route
 * encodes it a chunk at a time, so no caller holds a whole artifact. The caller reads `bytes` to
 * the end or cancels it. `signal` ends the object store request.
 */
export async function openSignedArtifact(db: PlatformDB, artifacts: StoreArtifactStore, signer: ArtifactSigner, listingId: string, ownerId: string, delivery?: { machineId: string; now?: Date }, signal?: AbortSignal) {
  const row = await db.executor.selectFrom('store_listings as l').innerJoin('store_listing_versions as v', 'v.id', 'l.live_version_id').innerJoin('store_publishers as p', 'p.id', 'l.publisher_id')
    .select(['l.id', 'l.slug', 'l.name', 'l.visibility', 'l.org_id', 'p.owner_clerk_id', 'v.id as versionId', 'v.version', 'v.state', 'v.artifact_sha256', 'v.capabilities', 'v.min_matrix_version', 'l.first_party'])
    .where('l.id', '=', listingId).where('l.status', '=', 'live').executeTakeFirst();
  if (!row || row.state !== 'live' || !row.artifact_sha256 || row.first_party) throw new StoreError('not_found');
  if (!await mayDownloadArtifact(db, row, ownerId)) throw new StoreError('not_found');
  const bytes = artifacts.open ? await artifacts.open(row.artifact_sha256, signal) : null;
  if (!bytes) throw new StoreError('unavailable');
  try {
    if (delivery) await recordStoreDelivery(db, { listingId: row.id, versionId: row.versionId, ownerId, machineId: delivery.machineId, ...(delivery.now ? { now: delivery.now } : {}) });
  } catch (error) {
    await bytes.cancel().catch((cancelError: unknown) => console.warn('[store] artifact stream cleanup failed', cancelError instanceof Error ? cancelError.name : 'UnknownError'));
    throw error;
  }
  const signed = {
    listingId: row.id, versionId: row.versionId, version: row.version, slug: row.slug, name: row.name, reviewState: 'live' as const,
    artifactSha256: row.artifact_sha256,
    signature: signer.sign({ listingId: row.id, versionId: row.versionId, artifactSha256: row.artifact_sha256, reviewState: 'live' }),
    signingKeyId: signer.keyId,
    capabilities: (typeof row.capabilities === 'string' ? JSON.parse(row.capabilities) : row.capabilities) as { id: string; name: string; optional: boolean; actions: string[] }[],
    // The served release's own minimum: an update is checked against the version it installs.
    ...(row.min_matrix_version === null ? {} : { minMatrixVersion: row.min_matrix_version }),
  };
  return { signed, bytes };
}

type ArtifactSigner = { keyId: string; sign(input: { listingId: string; versionId: string; artifactSha256: string; reviewState: string }): string };

/**
 * The signed artifact as one value, read whole (at most STORE_ARTIFACT_JSON_MAX_BYTES). For callers
 * that need the bytes in hand; the download route streams instead (openSignedArtifact).
 */
export async function signedArtifactFor(db: PlatformDB, artifacts: StoreArtifactStore, signer: ArtifactSigner, listingId: string, ownerId: string, delivery?: { machineId: string; now?: Date }) {
  const signal = AbortSignal.timeout(30_000);
  const { signed, bytes } = await openSignedArtifact(db, artifacts, signer, listingId, ownerId, delivery, signal);
  return { ...signed, artifactBase64: (await readArtifactBody(bytes, signal)).toString('base64') };
}
