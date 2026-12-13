import { createHmac } from 'node:crypto';
import { sql } from 'kysely';
import { z } from 'zod/v4';
import {
  STORE_CATALOG_PAGE_MAX,
  StoreError,
  StoreListingIdSchema,
  StoreListingReleaseSchema,
  StoreListingSchema,
  type StoreCatalogPage,
  type StoreListingRelease,
  type StorePlatformCatalogQuery,
  type StoreListing,
  type StoreListingDetail,
} from '@matrix-os/contracts/store';
import type { PlatformDB } from '../db.js';
import { appOrigin } from '../origins.js';
import { timingSafeTokenEquals } from '../platform-token.js';

/** Rows the public catalog may ever return: live public listings with a live version. */
export function publicListingsQuery(db: PlatformDB) {
  return db.executor.selectFrom('store_listings as l')
    .innerJoin('store_publishers as p', 'p.id', 'l.publisher_id')
    .innerJoin('store_listing_versions as v', 'v.id', 'l.live_version_id')
    .where('l.status', '=', 'live')
    .where('l.visibility', '=', 'public')
    .where('v.state', '=', 'live')
    .select([
      'l.id', 'l.slug', 'l.kind', 'l.name', 'l.tagline', 'l.description', 'l.category', 'l.icon', 'l.accent',
      'l.works_with', 'l.highlights', 'l.first_party', 'l.install_count', 'l.rating_sum', 'l.rating_count',
      'l.published_at', 'l.updated_at', 'v.version', 'v.min_matrix_version', 'v.decided_at as released_at', 'v.submitted_at', 'p.display_name', 'p.kind as publisher_kind',
    ]);
}

type ListingRow = Awaited<ReturnType<ReturnType<typeof publicListingsQuery>['executeTakeFirstOrThrow']>>;

function json(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

/** The path the permalink resolver is mounted at on the app origin (createStorePermalinkRoutes). */
export const STORE_PERMALINK_PATH = '/store/listing';

/**
 * A listing's canonical public link. It names the listing id, which is unique across publishers,
 * never the slug alone (two publishers can use one slug). The id's characters need no encoding.
 */
export function storeListingPermalink(listingId: string, env: NodeJS.ProcessEnv = process.env): string {
  return `${appOrigin(env)}${STORE_PERMALINK_PATH}/${listingId}`;
}

/** Rows are validated on the way out: a bad row is dropped and logged, never served. */
export function listingFromRow(row: ListingRow): StoreListing | null {
  const parsed = StoreListingSchema.safeParse({
    permalink: storeListingPermalink(row.id),
    id: row.id, slug: row.slug, kind: row.kind, name: row.name, tagline: row.tagline, description: row.description,
    category: row.category, icon: json(row.icon), ...(row.accent ? { accent: row.accent } : {}),
    creator: { kind: row.publisher_kind, name: row.display_name }, firstParty: row.first_party, version: row.version,
    rating: { average: row.rating_count > 0 ? Math.round((row.rating_sum / row.rating_count) * 10) / 10 : 0, count: row.rating_count },
    installCount: row.install_count, worksWith: json(row.works_with), highlights: json(row.highlights),
    publishedAt: row.published_at ?? row.updated_at, updatedAt: row.updated_at,
    // The live release's own date (the decision that made it live), as the publisher's listing reports it.
    releasedAt: row.released_at ?? row.submitted_at,
    // The live release's own minimum: the computer decides from it whether it can install (R-ER-4).
    ...(row.min_matrix_version === null ? {} : { minMatrixVersion: row.min_matrix_version }),
  });
  if (!parsed.success) {
    console.warn('[store] dropped an invalid listing row', row.id);
    return null;
  }
  return parsed.data;
}

const CursorSchema = z.tuple([z.union([z.int().nonnegative(), z.string().max(40)]), StoreListingIdSchema]);
type Cursor = z.infer<typeof CursorSchema>;

function cursorMac(key: Buffer, scope: string, payload: string): string {
  return createHmac('sha256', key).update(`matrix-store-browse/1\0${scope}\0${payload}`).digest('base64url');
}

function encodeCursor(key: Buffer, scope: string, cursor: Cursor): string {
  const payload = Buffer.from(JSON.stringify(cursor)).toString('base64url');
  return `${payload}.${cursorMac(key, scope, payload)}`;
}

function decodeCursor(key: Buffer, scope: string, value: string, sort: 'top' | 'new'): Cursor {
  const [payload, mac, extra] = value.split('.');
  if (!payload || !mac || extra !== undefined || !timingSafeTokenEquals(mac, cursorMac(key, scope, payload))) {
    throw new StoreError('invalid_request');
  }
  let raw: unknown;
  try { raw = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); }
  catch (error) { throw new StoreError('invalid_request', error); }
  const parsed = CursorSchema.safeParse(raw);
  if (!parsed.success || (sort === 'top' ? typeof parsed.data[0] !== 'number' : typeof parsed.data[0] !== 'string')) {
    throw new StoreError('invalid_request');
  }
  return parsed.data;
}

export async function listPublicCatalog(db: PlatformDB, query: StorePlatformCatalogQuery, key: Buffer, now: () => Date = () => new Date()): Promise<StoreCatalogPage> {
  const sort = query.sort ?? 'top';
  const limit = query.limit ?? STORE_CATALOG_PAGE_MAX;
  const scope = JSON.stringify([sort, query.category ?? null, query.kind ?? null, limit]);
  let q = publicListingsQuery(db);
  if (query.kind) q = q.where('l.kind', '=', query.kind);
  if (query.category) q = q.where('l.category', '=', query.category);
  if (query.cursor) {
    const [position, id] = decodeCursor(key, scope, query.cursor, sort);
    q = sort === 'top'
      ? q.where(eb => eb.or([eb('l.install_count', '<', position as number), eb.and([eb('l.install_count', '=', position as number), eb('l.id', '>', id)])]))
      : q.where(eb => eb.or([eb(sql<string>`coalesce(l.published_at, l.updated_at)`, '<', position as string), eb.and([eb(sql<string>`coalesce(l.published_at, l.updated_at)`, '=', position as string), eb('l.id', '>', id)])]));
  }
  q = sort === 'top'
    ? q.orderBy('l.install_count', 'desc').orderBy('l.id', 'asc')
    : q.orderBy(sql`coalesce(l.published_at, l.updated_at)`, 'desc').orderBy('l.id', 'asc');
  const rows = await q.limit(limit + 1).execute();
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const nextCursor = rows.length > limit && last
    ? encodeCursor(key, scope, [sort === 'top' ? last.install_count : (last.published_at ?? last.updated_at), last.id])
    : null;
  return {
    items: page.map(listingFromRow).filter((l): l is StoreListing => l !== null),
    nextCursor,
    asOf: now().toISOString(),
    stale: false,
  };
}

/**
 * The live releases of the named listings, for a computer's update check: one query for a batch of
 * installed apps. Only live public listings answer (the same rows as the catalog); any other id
 * has no entry. A row that does not validate is dropped and logged, never served.
 */
export async function lookupPublicReleases(db: PlatformDB, ids: readonly string[]): Promise<StoreListingRelease[]> {
  const rows = await publicListingsQuery(db).where('l.id', 'in', [...new Set(ids)]).orderBy('l.id', 'asc').execute();
  const releases: StoreListingRelease[] = [];
  for (const row of rows) {
    const parsed = StoreListingReleaseSchema.safeParse({
      id: row.id, version: row.version, worksWith: json(row.works_with),
      ...(row.min_matrix_version === null ? {} : { minMatrixVersion: row.min_matrix_version }),
    });
    if (parsed.success) releases.push(parsed.data);
    else console.warn('[store] dropped an invalid listing row', row.id);
  }
  return releases;
}

export async function getPublicListing(db: PlatformDB, id: string): Promise<StoreListingDetail | null> {
  const row = await publicListingsQuery(db).where('l.id', '=', id).executeTakeFirst();
  return row ? listingFromRow(row) : null;
}
