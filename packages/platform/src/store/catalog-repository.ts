import { sql } from 'kysely';
import {
  STORE_CATALOG_PAGE_MAX,
  StoreError,
  StoreListingSchema,
  type StoreCatalogPage,
  type StoreCatalogQuery,
  type StoreListing,
} from '@matrix-os/contracts/store';
import type { PlatformDB } from '../db.js';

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
      'l.published_at', 'l.updated_at', 'v.version', 'p.display_name', 'p.kind as publisher_kind',
    ]);
}

type ListingRow = Awaited<ReturnType<ReturnType<typeof publicListingsQuery>['executeTakeFirstOrThrow']>>;

function json(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

/** Rows are validated on the way out: a bad row is dropped and logged, never served. */
export function listingFromRow(row: ListingRow): StoreListing | null {
  const parsed = StoreListingSchema.safeParse({
    id: row.id, slug: row.slug, kind: row.kind, name: row.name, tagline: row.tagline, description: row.description,
    category: row.category, icon: json(row.icon), ...(row.accent ? { accent: row.accent } : {}),
    creator: { kind: row.publisher_kind, name: row.display_name }, firstParty: row.first_party, version: row.version,
    rating: { average: row.rating_count > 0 ? Math.round((row.rating_sum / row.rating_count) * 10) / 10 : 0, count: row.rating_count },
    installCount: row.install_count, worksWith: json(row.works_with), highlights: json(row.highlights),
    publishedAt: row.published_at ?? row.updated_at, updatedAt: row.updated_at,
  });
  if (!parsed.success) {
    console.warn('[store] dropped an invalid listing row', row.id);
    return null;
  }
  return parsed.data;
}

interface Cursor { s: 'top' | 'new'; k: number | string; id: string }

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function decodeCursor(value: string, sort: 'top' | 'new'): Cursor {
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Partial<Cursor>;
    if (parsed.s !== sort || typeof parsed.id !== 'string' || parsed.id.length > 96) throw new StoreError('invalid_request');
    if (sort === 'top' ? typeof parsed.k !== 'number' : typeof parsed.k !== 'string') throw new StoreError('invalid_request');
    return parsed as Cursor;
  } catch (error) {
    if (error instanceof StoreError) throw error;
    throw new StoreError('invalid_request', error);
  }
}

export async function listPublicCatalog(db: PlatformDB, query: StoreCatalogQuery, now: () => Date = () => new Date()): Promise<StoreCatalogPage> {
  const sort = query.sort ?? 'top';
  let q = publicListingsQuery(db);
  if (query.kind) q = q.where('l.kind', '=', query.kind);
  if (query.category) q = q.where('l.category', '=', query.category);
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor, sort);
    q = sort === 'top'
      ? q.where(eb => eb.or([eb('l.install_count', '<', cursor.k as number), eb.and([eb('l.install_count', '=', cursor.k as number), eb('l.id', '>', cursor.id)])]))
      : q.where(eb => eb.or([eb(sql<string>`coalesce(l.published_at, l.updated_at)`, '<', cursor.k as string), eb.and([eb(sql<string>`coalesce(l.published_at, l.updated_at)`, '=', cursor.k as string), eb('l.id', '>', cursor.id)])]));
  }
  q = sort === 'top'
    ? q.orderBy('l.install_count', 'desc').orderBy('l.id', 'asc')
    : q.orderBy(sql`coalesce(l.published_at, l.updated_at)`, 'desc').orderBy('l.id', 'asc');
  const rows = await q.limit(STORE_CATALOG_PAGE_MAX + 1).execute();
  const page = rows.slice(0, STORE_CATALOG_PAGE_MAX);
  const last = page.at(-1);
  const nextCursor = rows.length > STORE_CATALOG_PAGE_MAX && last
    ? encodeCursor({ s: sort, k: sort === 'top' ? last.install_count : (last.published_at ?? last.updated_at), id: last.id })
    : null;
  return {
    items: page.map(listingFromRow).filter((l): l is StoreListing => l !== null),
    nextCursor,
    asOf: now().toISOString(),
    stale: false,
  };
}

export async function getPublicListing(db: PlatformDB, id: string): Promise<StoreListing | null> {
  const row = await publicListingsQuery(db).where('l.id', '=', id).executeTakeFirst();
  return row ? listingFromRow(row) : null;
}
