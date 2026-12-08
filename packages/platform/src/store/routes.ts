import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod/v4';
import { StoreCatalogQuerySchema, StoreError, StoreInstallRecordSchema, StoreListingIdSchema, StoreRatingSetSchema, StoreSearchQuerySchema, storeErrorStatus } from '@matrix-os/contracts/store';
import { authenticateStoreMachine } from './machine-auth.js';
import { listStoreReviews, recordStoreInstall, setStoreRating } from './ratings-repository.js';
import { searchPublicCatalog } from './search-repository.js';
import type { PlatformDB } from '../db.js';
import { createBoundedRateLimiter, runtimeSelectionSourceKey } from '../request-admission.js';
import { getPublicListing, listPublicCatalog } from './catalog-repository.js';

export interface StoreRoutesOptions {
  db: PlatformDB | null;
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
  const sourceKey = options.sourceKey ?? ((c: Context) => runtimeSelectionSourceKey(c, options.edgeSecret));

  app.use('*', async (c, next) => {
    if (!limiter.check(`store:${sourceKey(c)}`)) return c.json({ error: 'busy' }, 429);
    if (!options.db) return c.json({ error: 'unavailable' }, 503);
    await next();
    if (c.res.ok) c.header('CDN-Cache-Control', 'max-age=60');
  });

  app.get('/catalog', async c => {
    try {
      const query = StoreCatalogQuerySchema.safeParse(c.req.query());
      if (!query.success) throw new StoreError('invalid_request');
      return c.json(await listPublicCatalog(options.db!, query.data));
    } catch (error) { return mapPlatformStoreError(c, wrapDb(error)); }
  });

  app.get('/search', async c => {
    try {
      const query = StoreSearchQuerySchema.safeParse(c.req.query());
      if (!query.success) throw new StoreError('invalid_request');
      return c.json(await searchPublicCatalog(options.db!, query.data));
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
export function createStoreMachineRoutes(options: { db: PlatformDB | null; platformSecret: string | undefined }): Hono {
  const app = new Hono();
  app.use('*', bodyLimit({ maxSize: 32 * 1024, onError: c => c.json({ error: 'too_large' }, 413) }));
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
