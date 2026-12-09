import { createHash, createHmac, randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import {
  STORE_CATALOG_MAX_PAGES,
  STORE_CATALOG_PAGE_MAX,
  StoreError,
  matchStoreListing,
  storeSearchTerms,
  type StoreListing,
  type StoreSearchPage,
  type StoreSearchQuery,
} from '@matrix-os/contracts/store';
import type { PlatformDB } from '../db.js';
import { timingSafeTokenEquals } from '../platform-token.js';
import { listingFromRow, publicListingsQuery } from './catalog-repository.js';

/**
 * Cursors are opaque and HMAC-signed, so a forged or edited cursor is invalid_request. The key is
 * derived from the platform secret so every instance (and a restarted one) reads the others'
 * cursors; without a secret (local development) it is per process.
 */
const DEV_CURSOR_KEY = randomBytes(32);
export function storeCursorKey(platformSecret: string | undefined): Buffer {
  return platformSecret ? createHash('sha256').update(`matrix-store-cursor/1\0${platformSecret}`).digest() : DEV_CURSOR_KEY;
}

function sign(key: Buffer, payload: string): string {
  return createHmac('sha256', key).update(payload).digest('base64url').slice(0, 32);
}

export function encodeSearchCursor(key: Buffer, page: number, q: string): string {
  const payload = Buffer.from(JSON.stringify({ p: page, h: sign(key, q) })).toString('base64url');
  return `${payload}.${sign(key, payload)}`;
}

export function decodeSearchCursor(key: Buffer, cursor: string, q: string): number {
  const [payload, mac] = cursor.split('.');
  if (!payload || !mac || !timingSafeTokenEquals(mac, sign(key, payload))) throw new StoreError('invalid_request');
  let parsed: { p?: unknown; h?: unknown };
  try { parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { p?: unknown; h?: unknown }; }
  catch (error) { throw new StoreError('invalid_request', error); }
  if (typeof parsed.p !== 'number' || !Number.isInteger(parsed.p) || parsed.p < 1 || parsed.p >= STORE_CATALOG_MAX_PAGES) throw new StoreError('invalid_request');
  if (parsed.h !== sign(key, q)) throw new StoreError('invalid_request');
  return parsed.p;
}

/** Terms become prefix lexemes; only letters and digits survive, so user text never reaches tsquery syntax. */
function tsquery(terms: readonly string[], mode: 'all' | 'any'): string {
  return terms.map(term => term.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean).map(term => `${term}:*`).join(mode === 'all' ? ' & ' : ' | ');
}

export async function searchPublicCatalog(db: PlatformDB, query: StoreSearchQuery, key: Buffer, now: () => Date = () => new Date()): Promise<StoreSearchPage> {
  const mode = query.match ?? 'all';
  const terms = storeSearchTerms(query.q);
  const expression = tsquery(terms, mode);
  if (!expression) throw new StoreError('invalid_request');
  const page = query.cursor ? decodeSearchCursor(key, query.cursor, `${mode}:${query.q}`) : 0;
  let q = publicListingsQuery(db).where(sql<boolean>`l.search @@ to_tsquery('simple', ${expression})`);
  if (query.category) q = q.where('l.category', '=', query.category);
  for (const service of query.worksWith ?? []) q = q.where(sql<boolean>`l.works_with @> ${JSON.stringify([{ id: service }])}::jsonb`);
  const rows = await q
    .orderBy(sql`ts_rank(l.search, to_tsquery('simple', ${expression}))`, 'desc')
    .orderBy('l.install_count', 'desc')
    .orderBy('l.id', 'asc')
    .offset(page * STORE_CATALOG_PAGE_MAX)
    .limit(STORE_CATALOG_PAGE_MAX + 1)
    .execute();
  const listings = rows.slice(0, STORE_CATALOG_PAGE_MAX).map(listingFromRow).filter((l): l is StoreListing => l !== null);
  const more = rows.length > STORE_CATALOG_PAGE_MAX && page + 1 < STORE_CATALOG_MAX_PAGES;
  return {
    items: listings.map(listing => ({ listing: { ...listing, installed: false }, matched: matchStoreListing(listing, terms, 'any')?.matched ?? [] })),
    nextCursor: more ? encodeSearchCursor(key, page + 1, `${mode}:${query.q}`) : null,
    asOf: now().toISOString(),
    stale: false,
    match: mode,
  };
}
