import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import { STORE_ARTIFACT_HTTP_MAX_BYTES, StorePlatformCatalogQuerySchema, StoreError, StoreOrgActionSchema, StoreOrgIdSchema, StoreInstallRecordSchema, StoreKillActionSchema, StoreReviewDecisionSchema, StoreSubmissionSchema, StoreListingIdSchema, StoreRatingSetSchema, StoreSearchQuerySchema, storeErrorStatus } from '@matrix-os/contracts/store';
import { authenticateStoreMachine } from './machine-auth.js';
import { listStoreReviews, recordStoreInstall, recordStoreUninstall, setStoreRating } from './ratings-repository.js';
import type { StoreArtifactStore } from './artifact-store.js';
import { decideStoreReview, listPublisherListings, reviewQueue, signedArtifactFor, submitStoreVersion } from './submissions.js';
import type { StoreSigner } from './signing.js';
import { decideOrgRequest, getOrgStore, listUserOrgs, orgInstallGate, requestOrgApproval, setOrgApproval, setOrgPolicy } from './org-store.js';
import { searchPublicCatalog, storeCursorKey } from './search-repository.js';
import { applyKillAction, signedKillList } from './kill-list.js';
import type { PlatformDB } from '../db.js';
import { createBoundedRateLimiter, runtimeSelectionSourceKey } from '../request-admission.js';
import { getPublicListing, listPublicCatalog } from './catalog-repository.js';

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
    if (c.res.ok) c.header('CDN-Cache-Control', 'max-age=60');
  });

  app.get('/catalog', async c => {
    try {
      const query = StorePlatformCatalogQuerySchema.safeParse(c.req.query());
      if (!query.success) throw new StoreError('invalid_request');
      return c.json(await listPublicCatalog(options.db!, query.data, cursorKey));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.get('/search', async c => {
    try {
      const query = StoreSearchQuerySchema.safeParse(c.req.query());
      if (!query.success) throw new StoreError('invalid_request');
      return c.json(await searchPublicCatalog(options.db!, query.data, cursorKey));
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
      return c.json(listing);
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

/**
 * Machine routes, mounted at `/internal/containers/:handle/store` (spec 2786 auth matrix): the
 * computer's machine-bound bearer names the owner; bodies are capped at 32 KB.
 */
export function createStoreMachineRoutes(options: { db: PlatformDB | null; platformSecret: string | undefined; artifacts?: StoreArtifactStore | null; signer?: StoreSigner | null }): Hono {
  const app = new Hono();
  const small = bodyLimit({ maxSize: 32 * 1024, onError: c => c.json({ error: 'too_large' }, 413) });
  const submission = bodyLimit({ maxSize: STORE_ARTIFACT_HTTP_MAX_BYTES, onError: c => c.json({ error: 'too_large' }, 413) });
  // Submissions carry the encoded artifact. Every other machine route stays at 32 KB.
  app.use('*', (c, next) => (c.req.path.endsWith('/submissions') ? submission : small)(c, next));
  app.use('*', async (c, next) => { c.header('Cache-Control', 'no-store'); await next(); });

  app.post('/installs', async c => {
    try {
      const machine = await authenticateStoreMachine(c, options.db, options.platformSecret);
      const body = StoreInstallRecordSchema.safeParse(await readJson(c));
      if (!body.success) throw new StoreError('invalid_request');
      const recorded = await recordStoreInstall(options.db!, { listingId: body.data.listingId, ownerId: machine.ownerId, machineId: machine.machineId, source: body.data.source });
      return c.json({ recorded });
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.post('/submissions', async c => {
    try {
      const machine = await authenticateStoreMachine(c, options.db, options.platformSecret);
      if (!options.artifacts) throw new StoreError('unavailable');
      const body = StoreSubmissionSchema.safeParse(await readJson(c));
      if (!body.success) throw new StoreError('invalid_request');
      return c.json(await submitStoreVersion(options.db!, options.artifacts, { ownerId: machine.ownerId, handle: machine.handle, submission: body.data }), 201);
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.get('/listings/:id/artifact', async c => {
    try {
      const machine = await authenticateStoreMachine(c, options.db, options.platformSecret);
      const id = StoreListingIdSchema.safeParse(c.req.param('id'));
      if (!id.success) throw new StoreError('invalid_request');
      if (!options.artifacts || !options.signer) throw new StoreError('unavailable');
      return c.json(await signedArtifactFor(options.db!, options.artifacts, options.signer, id.data, machine.ownerId, { machineId: machine.machineId }));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  // The computer uninstalled the app: its owner stops being eligible to rate it (R-DT-5).
  app.delete('/listings/:id/install', async c => {
    try {
      const machine = await authenticateStoreMachine(c, options.db, options.platformSecret);
      const id = StoreListingIdSchema.safeParse(c.req.param('id'));
      if (!id.success) throw new StoreError('invalid_request');
      return c.json({ removed: await recordStoreUninstall(options.db!, { listingId: id.data, ownerId: machine.ownerId, machineId: machine.machineId }) });
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  // ── Org store (S-C1/S-C2): the machine's owner acts as themself in their orgs ──
  const orgId = (c: Context) => { const id = StoreOrgIdSchema.safeParse(c.req.param('orgId')); if (!id.success) throw new StoreError('invalid_request'); return id.data; };
  app.get('/orgs', async c => {
    try {
      const machine = await authenticateStoreMachine(c, options.db, options.platformSecret);
      return c.json({ items: await listUserOrgs(options.db!, machine.ownerId) });
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });
  app.get('/orgs/:orgId/store', async c => {
    try {
      const machine = await authenticateStoreMachine(c, options.db, options.platformSecret);
      return c.json(await getOrgStore(options.db!, machine.ownerId, orgId(c)));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });
  app.get('/orgs/:orgId/store/gate', async c => {
    try {
      const machine = await authenticateStoreMachine(c, options.db, options.platformSecret);
      const listingId = StoreListingIdSchema.safeParse(c.req.query('listingId'));
      if (!listingId.success) throw new StoreError('invalid_request');
      return c.json(await orgInstallGate(options.db!, machine.ownerId, orgId(c), listingId.data));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });
  app.post('/orgs/:orgId/store/actions', async c => {
    try {
      const machine = await authenticateStoreMachine(c, options.db, options.platformSecret);
      const id = orgId(c);
      const action = StoreOrgActionSchema.safeParse(await readJson(c));
      if (!action.success) throw new StoreError('invalid_request');
      const a = action.data;
      switch (a.type) {
        case 'set_policy': return c.json({ revision: await setOrgPolicy(options.db!, machine.ownerId, id, a.policy, a.baseRevision) });
        case 'request': return c.json(await requestOrgApproval(options.db!, { userId: machine.ownerId, userName: machine.handle, orgId: id, listingId: a.listingId, reason: a.reason }));
        case 'decide': return c.json(await decideOrgRequest(options.db!, { userId: machine.ownerId, orgId: id, requestId: a.requestId, baseRevision: a.baseRevision, decision: a.decision }));
        case 'set_approval': await setOrgApproval(options.db!, machine.ownerId, id, a.listingId, a.enabled); return c.json({ ok: true });
        default: { const exhaustive: never = a; throw new StoreError('invalid_request', exhaustive); }
      }
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.get('/publisher/listings', async c => {
    try {
      const machine = await authenticateStoreMachine(c, options.db, options.platformSecret);
      return c.json({ items: await listPublisherListings(options.db!, machine.ownerId) });
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.put('/listings/:id/rating', async c => {
    try {
      const machine = await authenticateStoreMachine(c, options.db, options.platformSecret);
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
