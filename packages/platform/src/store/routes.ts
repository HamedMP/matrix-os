import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { setCookie } from 'hono/cookie';
import { z } from 'zod/v4';
import { STORE_ARTIFACT_HTTP_MAX_BYTES, STORE_LINK_COOKIE, STORE_LINK_MAX_AGE_SECONDS, STORE_LINK_PARAM,StorePlatformCatalogQuerySchema, StoreError, StoreOrgActionSchema, StoreOrgIdSchema, StoreScopeDigestSchema, StoreVersionIdSchema, StoreInstallRecordSchema, StoreKillActionSchema, StoreReviewDecisionSchema, StoreSubmissionSchema, StoreListingIdSchema, StoreListingLookupRequestSchema, StoreRatingSetSchema, StoreSearchQuerySchema, StoreAnalyticsDaysSchema, storeErrorStatus, type StoreSwitchesAnswer } from '@matrix-os/contracts/store';
import { getListingAnalytics } from './listing-analytics.js';
import { authenticateStoreMachine, type StoreMachine } from './machine-auth.js';
import { listStoreReviews, recordStoreInstall, recordStoreUninstall, setStoreRating } from './ratings-repository.js';
import type { StoreArtifactStore } from './artifact-store.js';
import { decideStoreReview, listPublisherListings, openSignedArtifact, requireSubmittableVisibility, reviewQueue, submitStoreVersion } from './submissions.js';
import { STORE_DOWNLOAD_TIMEOUT_MS, createDownloadAdmission, signedArtifactBody } from './artifact-download.js';
import type { StoreSigner } from './signing.js';
import { decideOrgRequest, getOrgStore, listUserOrgs, orgInstallGate, requestOrgApproval, setOrgApproval, setOrgPolicy } from './org-store.js';
import { searchPublicCatalog, storeCursorKey } from './search-repository.js';
import { applyKillAction, signedKillList } from './kill-list.js';
import type { PlatformDB } from '../db.js';
import { appOrigin } from '../origins.js';
import { createBoundedRateLimiter, runtimeSelectionSourceKey } from '../request-admission.js';
import { getPublicListing, listPublicCatalog, lookupPublicReleases } from './catalog-repository.js';
import { STORE_SHAPE_HEADER } from '@matrix-os/contracts/store';
import { analyticsForShape, catalogPageForShape, listingForShape, searchPageForShape, storeShape, type StoreShape } from './response-shape.js';

export interface StoreRoutesOptions {
  db: PlatformDB | null;
  /** Signs catalog and search cursors with a key shared by every instance (derived from the platform secret). */
  cursorSecret?: string;
  /** Public keys of the artifact keyring (`GET /keys`); computers pin them. */
  keyring?: { id: string; publicKeyPem: string }[];
  /** Signs the kill list; without one (production without a key) the kill list is unavailable. */
  killSigner?: StoreSigner | null;
  edgeSecret?: string;
  /** Test seam; production keys by the trusted client address. */
  sourceKey?: (c: Context) => string;
  ratePerMinute?: number;
}

/** One mapper: generic codes only; Postgres and provider details stay in the server log. */
export function mapPlatformStoreError(c: Context, error: unknown): Response {
  if (error instanceof StoreError) {
    if (error.code === 'unavailable') console.warn('[store] unavailable', error.internalCause instanceof Error ? error.internalCause.name : '');
    return c.json({ error: error.code }, storeErrorStatus(error.code));
  }
  console.error('[store] request failed', error instanceof Error ? error.name : 'UnknownError');
  return c.json({ error: 'unavailable' }, 503);
}

/** Public catalog (spec 2786): `live` + `public` listings only, rate-limited and CDN-cacheable for 60 s. */
export function createStoreRoutes(options: StoreRoutesOptions): Hono {
  const app = new Hono();
  const limiter = createBoundedRateLimiter(options.ratePerMinute ?? 60);
  const cursorKey = storeCursorKey(options.cursorSecret);
  const sourceKey = options.sourceKey ?? ((c: Context) => runtimeSelectionSourceKey(c, options.edgeSecret));

  app.use('*', async (c, next) => {
    if (!limiter.check(`store:${sourceKey(c)}`)) return c.json({ error: 'busy' }, 429);
    if (!options.db) return c.json({ error: 'unavailable' }, 503);
    await next();
    if (c.res.ok && !c.res.headers.has('CDN-Cache-Control')) c.header('CDN-Cache-Control', 'max-age=60');
  });

  /**
   * The shape this caller reads, for a route whose answer differs by shape (response-shape.ts).
   * One address then has two answers, so the answer varies by the header, and only shape 1, which
   * every computer reads, is offered to the CDN: a cache that keys on the address alone can never
   * hand a shape 2 answer to a computer that would refuse it.
   */
  const shapeFor = (c: Context): StoreShape => {
    const shape = storeShape(c);
    c.header('Vary', STORE_SHAPE_HEADER, { append: true });
    if (shape !== 1) c.header('CDN-Cache-Control', 'no-store');
    return shape;
  };

  app.get('/catalog', async c => {
    try {
      const query = StorePlatformCatalogQuerySchema.safeParse(c.req.query());
      if (!query.success) throw new StoreError('invalid_request');
      return c.json(catalogPageForShape(await listPublicCatalog(options.db!, query.data, cursorKey), shapeFor(c)));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.get('/search', async c => {
    try {
      const query = StoreSearchQuerySchema.safeParse(c.req.query());
      if (!query.success) throw new StoreError('invalid_request');
      return c.json(searchPageForShape(await searchPublicCatalog(options.db!, query.data, cursorKey), shapeFor(c)));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.get('/keys', c => c.json({ keys: options.keyring ?? [] }));
  // Public and signed: a computer trusts it only after checking the signature and the sequence.
  app.get('/kill-list', async c => {
    try {
      if (!options.db || !options.killSigner) throw new StoreError('unavailable');
      c.header('Cache-Control', 'no-store');
      return c.json(await signedKillList(options.db, options.killSigner));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.get('/listings/:id/reviews', async c => {
    try {
      const id = StoreListingIdSchema.safeParse(c.req.param('id'));
      const cursor = z.string().max(16).optional().safeParse(c.req.query('cursor'));
      if (!id.success || !cursor.success) throw new StoreError('invalid_request');
      return c.json(await listStoreReviews(options.db!, id.data, cursor.data));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.get('/listings/:id', async c => {
    try {
      const id = StoreListingIdSchema.safeParse(c.req.param('id'));
      if (!id.success) throw new StoreError('invalid_request');
      const listing = await getPublicListing(options.db!, id.data);
      if (!listing) throw new StoreError('not_found');
      return c.json(listingForShape(listing, shapeFor(c)));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  return app;
}

/**
 * Resolves a listing's permalink, mounted at `/store` on the app origin (`/store/listing/:id`,
 * storeListingPermalink). Public and rate-limited per source like the catalog. A live public
 * listing redirects into the app with its id in `?store=`; anything else is `not_found`, so a
 * link never tells whether a private listing exists.
 *
 * Sign-in and choosing a computer keep only allowlisted return addresses, so the query is lost
 * for a recipient who is signed out. The checked id therefore also rides in a 30 minute cookie on
 * the app origin (STORE_LINK_COOKIE), readable by the shell, which opens the Store on that
 * listing and removes both (useWebStoreLink). The value is a public listing id, nothing else.
 */
export function createStorePermalinkRoutes(options: Pick<StoreRoutesOptions, 'db' | 'edgeSecret' | 'sourceKey' | 'ratePerMinute'>): Hono {
  const app = new Hono();
  const limiter = createBoundedRateLimiter(options.ratePerMinute ?? 60);
  const sourceKey = options.sourceKey ?? ((c: Context) => runtimeSelectionSourceKey(c, options.edgeSecret));
  app.get('/listing/:id', async c => {
    try {
      if (!limiter.check(`store-link:${sourceKey(c)}`)) throw new StoreError('busy');
      if (!options.db) throw new StoreError('unavailable');
      const id = StoreListingIdSchema.safeParse(c.req.param('id'));
      if (!id.success) throw new StoreError('invalid_request');
      const listing = await getPublicListing(options.db, id.data);
      if (!listing) throw new StoreError('not_found');
      const target = new URL('/', appOrigin());
      target.searchParams.set(STORE_LINK_PARAM, listing.id);
      setCookie(c, STORE_LINK_COOKIE, listing.id, { path: '/', maxAge: STORE_LINK_MAX_AGE_SECONDS, sameSite: 'Lax', secure: target.protocol === 'https:' });
      c.header('Cache-Control', 'no-store');
      return c.redirect(target.toString(), 302);
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });
  return app;
}

function wrapDb(error: unknown): unknown {
  return error instanceof StoreError ? error : new StoreError('unavailable', error);
}

async function readJson(c: Context): Promise<unknown> {
  try { return await c.req.json(); }
  catch (error) {
    if (error instanceof SyntaxError) throw new StoreError('invalid_request');
    throw error;
  }
}

/** Submission bodies held in memory at once, across all computers: three of the largest. */
export const STORE_UPLOAD_BUDGET_BYTES = 3 * STORE_ARTIFACT_HTTP_MAX_BYTES;
const STORE_UPLOADS_MAX = 32;

/**
 * Admission for submission uploads, per platform instance. An upload reserves its declared size
 * (a streamed body of unknown size reserves the largest allowed) until its request ends.
 * - One upload per owner at a time (`busy`), so one owner cannot hold the whole budget.
 * - At most 32 uploads and `budgetBytes` in total; over either, the caller gets `unavailable`.
 */
function createUploadAdmission(budgetBytes: number) {
  const owners = new Set<string>(); // At most STORE_UPLOADS_MAX entries; an entry leaves when its request ends.
  let reserved = 0;
  return (ownerId: string, bytes: number): (() => void) => {
    if (owners.has(ownerId)) throw new StoreError('busy');
    if (owners.size >= STORE_UPLOADS_MAX || reserved + bytes > budgetBytes) throw new StoreError('unavailable');
    owners.add(ownerId);
    reserved += bytes;
    return () => { if (owners.delete(ownerId)) reserved -= bytes; };
  };
}

type StoreMachineEnv = { Variables: { machine: StoreMachine } };

/**
 * Machine routes, mounted at `/internal/containers/:handle/store` (spec 2786 auth matrix): the
 * computer's machine-bound bearer names the owner. In order, for every request:
 * 1. the bearer is checked, before any body byte is read;
 * 2. the body is limited: 32 KB, or for a submission the encoded artifact limit within the
 *    instance's upload budget (`uploadBudgetBytes`).
 * An artifact download is admitted per owner and per instance (`downloads`, createDownloadAdmission)
 * and streamed, so neither direction can fill an instance's memory.
 */
export function createStoreMachineRoutes(options: { db: PlatformDB | null; platformSecret: string | undefined; artifacts?: StoreArtifactStore | null; signer?: StoreSigner | null; uploadBudgetBytes?: number; downloads?: { max?: number; timeoutMs?: number };
  /** The install and publish switches per owner (mount.ts). Left out: no flags are wired, both open. */
  switches?: { install(ownerId: string): Promise<boolean>; publish(ownerId: string): Promise<boolean> };
}): Hono<StoreMachineEnv> {
  const app = new Hono<StoreMachineEnv>();
  const switches = options.switches ?? { install: async () => true, publish: async () => true };
  const admitDownload = createDownloadAdmission(options.downloads?.max);
  const downloadTimeoutMs = options.downloads?.timeoutMs ?? STORE_DOWNLOAD_TIMEOUT_MS;
  const small = bodyLimit({ maxSize: 32 * 1024, onError: c => c.json({ error: 'too_large' }, 413) });
  const submission = bodyLimit({ maxSize: STORE_ARTIFACT_HTTP_MAX_BYTES, onError: c => c.json({ error: 'too_large' }, 413) });
  const admitUpload = createUploadAdmission(options.uploadBudgetBytes ?? STORE_UPLOAD_BUDGET_BYTES);
  app.use('*', async (c, next) => { c.header('Cache-Control', 'no-store'); await next(); });
  app.use('*', async (c, next) => {
    try { c.set('machine', await authenticateStoreMachine(c, options.db, options.platformSecret)); }
    catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
    await next();
  });
  // Submissions carry the encoded artifact. Every other machine route stays at 32 KB.
  app.use('*', async (c, next) => {
    if (c.req.method !== 'POST' || !c.req.path.endsWith('/submissions')) return small(c, next);
    // Publishing paused for this owner: refused before any of the artifact is read.
    if (!await switches.publish(c.get('machine').ownerId)) return c.json({ error: 'paused' }, 503);
    const declared = c.req.header('transfer-encoding') ? undefined : c.req.header('content-length');
    const size = declared === undefined ? STORE_ARTIFACT_HTTP_MAX_BYTES : /^\d{1,12}$/.test(declared) ? Number(declared) : Number.NaN;
    if (Number.isNaN(size)) return c.json({ error: 'invalid_request' }, 400);
    if (size > STORE_ARTIFACT_HTTP_MAX_BYTES) return c.json({ error: 'too_large' }, 413);
    let release: () => void;
    try { release = admitUpload(c.get('machine').ownerId, size); }
    catch (error) {
      // Over the budget is a short wait, not an outage: say when to try again.
      if (error instanceof StoreError && error.code === 'unavailable') c.header('Retry-After', '5');
      return mapPlatformStoreError(c, wrapDb(error));
    }
    try { return await submission(c, next); }
    finally { release(); }
  });

  // The Store's mutation switches for this computer's owner (PostHog, resolved here): the
  // computer's gateway reads them to pause its own install and publish routes. Booleans only.
  app.get('/switches', async c => {
    try {
      const { ownerId } = c.get('machine');
      const [install, publish] = await Promise.all([switches.install(ownerId), switches.publish(ownerId)]);
      return c.json({ install, publish } satisfies StoreSwitchesAnswer);
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.post('/installs', async c => {
    try {
      const machine = c.get('machine');
      const body = StoreInstallRecordSchema.safeParse(await readJson(c));
      if (!body.success) throw new StoreError('invalid_request');
      const recorded = await recordStoreInstall(options.db!, { listingId: body.data.listingId, ownerId: machine.ownerId, machineId: machine.machineId, source: body.data.source });
      return c.json({ recorded });
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.post('/submissions', async c => {
    try {
      const machine = c.get('machine');
      if (!options.artifacts) throw new StoreError('unavailable');
      const body = StoreSubmissionSchema.safeParse(await readJson(c));
      if (!body.success) throw new StoreError('invalid_request');
      requireSubmittableVisibility(body.data.visibility);
      return c.json(await submitStoreVersion(options.db!, options.artifacts, { ownerId: machine.ownerId, handle: machine.handle, submission: body.data }), 201);
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.get('/listings/:id/artifact', async c => {
    try {
      const machine = c.get('machine');
      const id = StoreListingIdSchema.safeParse(c.req.param('id'));
      if (!id.success) throw new StoreError('invalid_request');
      // Installs and updates paused for this owner: no artifact leaves the platform.
      if (!await switches.install(machine.ownerId)) throw new StoreError('paused');
      if (!options.artifacts || !options.signer) throw new StoreError('unavailable');
      let release: () => void;
      try { release = admitDownload(machine.ownerId); }
      catch (error) {
        // Every place taken is a short wait, not an outage: say when to try again.
        if (error instanceof StoreError && error.code === 'unavailable') c.header('Retry-After', '5');
        throw error;
      }
      try {
        const { signed, bytes } = await openSignedArtifact(options.db!, options.artifacts, options.signer, id.data, machine.ownerId, { machineId: machine.machineId }, AbortSignal.timeout(downloadTimeoutMs));
        // The place is held until the answer ends, however it ends (signedArtifactBody).
        return c.body(signedArtifactBody(signed, bytes, { timeoutMs: downloadTimeoutMs, onEnd: release }), 200, { 'Content-Type': 'application/json' });
      } catch (error) { release(); throw error; }
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  // Update checks: one request names a batch of installed listings (at most 50), instead of one
  // public listing read per app, which runs into the catalog's per-source rate limit.
  app.post('/listings/lookup', async c => {
    try {
      const body = StoreListingLookupRequestSchema.safeParse(await readJson(c));
      if (!body.success) throw new StoreError('invalid_request');
      return c.json({ items: await lookupPublicReleases(options.db!, body.data.ids) });
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  // The computer uninstalled the app: its owner stops being eligible to rate it (R-DT-5).
  app.delete('/listings/:id/install', async c => {
    try {
      const machine = c.get('machine');
      const id = StoreListingIdSchema.safeParse(c.req.param('id'));
      if (!id.success) throw new StoreError('invalid_request');
      return c.json({ removed: await recordStoreUninstall(options.db!, { listingId: id.data, ownerId: machine.ownerId, machineId: machine.machineId }) });
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  // ── Org store (S-C1/S-C2): the machine's owner acts as themself in their orgs ──
  const orgId = (c: Context) => { const id = StoreOrgIdSchema.safeParse(c.req.param('orgId')); if (!id.success) throw new StoreError('invalid_request'); return id.data; };
  app.get('/orgs', async c => {
    try {
      const machine = c.get('machine');
      return c.json({ items: await listUserOrgs(options.db!, machine.ownerId) });
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });
  app.get('/orgs/:orgId/store', async c => {
    try {
      const machine = c.get('machine');
      return c.json(await getOrgStore(options.db!, machine.ownerId, orgId(c)));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });
  app.get('/orgs/:orgId/store/gate', async c => {
    try {
      const machine = c.get('machine');
      const listingId = StoreListingIdSchema.safeParse(c.req.query('listingId'));
      // The computer names the release it is about to publish; without one the live release is judged.
      const versionId = StoreVersionIdSchema.optional().safeParse(c.req.query('versionId'));
      // A computer that grants from its own copy of the release (a bundled starter) names that copy's scope set.
      const scopesDigest = StoreScopeDigestSchema.optional().safeParse(c.req.query('scopesDigest'));
      if (!listingId.success || !versionId.success || !scopesDigest.success) throw new StoreError('invalid_request');
      return c.json(await orgInstallGate(options.db!, machine.ownerId, orgId(c), listingId.data, versionId.data, scopesDigest.data));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });
  app.post('/orgs/:orgId/store/actions', async c => {
    try {
      const machine = c.get('machine');
      const id = orgId(c);
      const action = StoreOrgActionSchema.safeParse(await readJson(c));
      if (!action.success) throw new StoreError('invalid_request');
      const a = action.data;
      switch (a.type) {
        case 'set_policy': return c.json({ revision: await setOrgPolicy(options.db!, machine.ownerId, id, a.policy, a.baseRevision) });
        case 'request': return c.json(await requestOrgApproval(options.db!, { userId: machine.ownerId, userName: machine.handle, orgId: id, listingId: a.listingId, reason: a.reason, ...(a.versionId === undefined ? {} : { versionId: a.versionId }) }));
        case 'decide': return c.json(await decideOrgRequest(options.db!, { userId: machine.ownerId, orgId: id, requestId: a.requestId, baseRevision: a.baseRevision, decision: a.decision, ...(a.versionId === undefined ? {} : { versionId: a.versionId }), ...(a.scopesDigest === undefined ? {} : { scopesDigest: a.scopesDigest }) }));
        case 'set_approval': return c.json({ ok: true, revision: await setOrgApproval(options.db!, machine.ownerId, id, a.listingId, a.enabled, a.baseRevision) });
        default: { const exhaustive: never = a; throw new StoreError('invalid_request', exhaustive); }
      }
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.get('/publisher/listings', async c => {
    try {
      const machine = c.get('machine');
      return c.json({ items: await listPublisherListings(options.db!, machine.ownerId) });
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  // R-PS-3: one listing's aggregates for its publisher (the machine's owner). A listing that is
  // someone else's is `not_found`, like one that does not exist.
  app.get('/publisher/listings/:id/analytics', async c => {
    try {
      const machine = c.get('machine');
      const id = StoreListingIdSchema.safeParse(c.req.param('id'));
      const asked = c.req.queries('days') ?? [];
      const days = StoreAnalyticsDaysSchema.optional().safeParse(asked[0]);
      if (!id.success || asked.length > 1 || !days.success) throw new StoreError('invalid_request');
      // Machine answers are never cached (`no-store` above), so only the body follows the shape.
      return c.json(analyticsForShape(await getListingAnalytics(options.db!, { ownerId: machine.ownerId, listingId: id.data, ...(days.data === undefined ? {} : { days: days.data }) }), storeShape(c)));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.put('/listings/:id/rating', async c => {
    try {
      const machine = c.get('machine');
      const id = StoreListingIdSchema.safeParse(c.req.param('id'));
      const body = StoreRatingSetSchema.safeParse(await readJson(c));
      if (!id.success || !body.success) throw new StoreError('invalid_request');
      const review = body.data.review && body.data.review.length > 0 ? body.data.review : null;
      return c.json(await setStoreRating(options.db!, { listingId: id.data, userId: machine.ownerId, rating: body.data.rating, review }));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  return app;
}

/**
 * Operator review queue, mounted at `/admin/store` behind the platform admin bearer. The Clerk
 * reviewer console with the `STORE_REVIEWER_USER_IDS` allowlist (spec 2786 Q2) replaces it.
 */
export function createStoreAdminRoutes(options: { db: PlatformDB | null; signer: StoreSigner | null }): Hono {
  const app = new Hono();
  app.use('*', bodyLimit({ maxSize: 16 * 1024, onError: c => c.json({ error: 'too_large' }, 413) }));
  app.get('/reviews', async c => {
    try {
      if (!options.db) throw new StoreError('unavailable');
      return c.json({ items: await reviewQueue(options.db) });
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });
  app.post('/reviews/:versionId/decision', async c => {
    try {
      if (!options.db) throw new StoreError('unavailable');
      const versionId = z.uuid().safeParse(c.req.param('versionId'));
      const body = StoreReviewDecisionSchema.safeParse(await readJson(c));
      if (!versionId.success || !body.success) throw new StoreError('invalid_request');
      return c.json(await decideStoreReview(options.db, { versionId: versionId.data, baseRevision: body.data.baseRevision, reviewerId: 'operator', signer: options.signer, decision: body.data.decision, ruleId: body.data.ruleId, message: body.data.message }));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });
  // Quarantine or release a listing; computers pick it up from the signed kill list.
  app.post('/kill-list', async c => {
    try {
      if (!options.db) throw new StoreError('unavailable');
      const body = StoreKillActionSchema.safeParse(await readJson(c));
      if (!body.success) throw new StoreError('invalid_request');
      return c.json(await applyKillAction(options.db, body.data, 'operator'));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });
  return app;
}
