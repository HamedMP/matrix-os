import type { Context } from 'hono';
import { STORE_SHAPE_CURRENT, STORE_SHAPE_HEADER, type StoreCatalogPage, type StoreListing, type StoreListingAnalytics, type StoreSearchPage } from '@matrix-os/contracts/store';

/**
 * The response shape the caller reads (contracts `shape.ts`): 2 only when it says exactly that,
 * otherwise 1. Deployed computers send no header and read with strict schemas, so everything added
 * since the first shape is left out for them. Every field added to a platform Store answer must be
 * dropped here for shape 1.
 */
export type StoreShape = 1 | 2;

export function storeShape(c: Context): StoreShape {
  return c.req.header(STORE_SHAPE_HEADER) === STORE_SHAPE_CURRENT ? 2 : 1;
}

/** Shape 1 has no `releasedAt`. */
export function listingForShape<T extends StoreListing>(listing: T, shape: StoreShape): T {
  if (shape === 2) return listing;
  const first = { ...listing };
  delete first.releasedAt;
  return first;
}

export function catalogPageForShape(page: StoreCatalogPage, shape: StoreShape): StoreCatalogPage {
  return shape === 2 ? page : { ...page, items: page.items.map(item => listingForShape(item, shape)) };
}

export function searchPageForShape(page: StoreSearchPage, shape: StoreShape): StoreSearchPage {
  return shape === 2 ? page : { ...page, items: page.items.map(item => ({ ...item, listing: listingForShape(item.listing, shape) })) };
}

/** Shape 1 has no `timeZone` (days were UTC days then too). */
export function analyticsForShape(report: StoreListingAnalytics, shape: StoreShape): StoreListingAnalytics {
  if (shape === 2) return report;
  const first = { ...report };
  delete first.timeZone;
  return first;
}
