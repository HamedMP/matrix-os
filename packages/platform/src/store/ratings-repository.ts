import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { StoreError, type StoreReviewPage } from '@matrix-os/contracts/store';
import type { PlatformDB } from '../db.js';

const REVIEWS_PAGE = 20;

/**
 * Records an install for analytics and update offers (R-MY-3: the computer's manifests stay the
 * source of truth). The count moves only when the row is new: ON CONFLICT DO NOTHING RETURNING,
 * in the same transaction as the increment.
 */
export async function recordStoreInstall(db: PlatformDB, input: { listingId: string; ownerId: string; machineId: string; source: 'search' | 'category' | 'made_for_you' | 'link' | 'org' | 'other'; now?: Date }): Promise<boolean> {
  const now = (input.now ?? new Date()).toISOString();
  return db.transaction(async trx => {
    const listing = await trx.executor.selectFrom('store_listings').select(['id', 'live_version_id']).where('id', '=', input.listingId).where('status', '=', 'live').forUpdate().executeTakeFirst();
    if (!listing) throw new StoreError('not_found');
    const inserted = await trx.executor.insertInto('store_installs')
      .values({ listing_id: listing.id, owner_clerk_id: input.ownerId, machine_id: input.machineId, version_id: listing.live_version_id, installed_at: now, removed_at: null })
      .onConflict(oc => oc.columns(['listing_id', 'owner_clerk_id', 'machine_id']).doNothing())
      .returning('listing_id').executeTakeFirst();
    if (!inserted) return false;
    await trx.executor.updateTable('store_listings').set(eb => ({ install_count: eb('install_count', '+', 1) })).where('id', '=', listing.id).execute();
    await trx.executor.insertInto('store_install_events').values({ id: randomUUID(), listing_id: listing.id, version_id: listing.live_version_id, source: input.source, day: now.slice(0, 10) }).execute();
    return true;
  });
}

/**
 * R-DT-5: only an installer may rate; one rating per person per listing, editable. The upsert and
 * the aggregate change commit together, so the aggregate can never drift from the rows.
 */
export async function setStoreRating(db: PlatformDB, input: { listingId: string; userId: string; rating: number; review: string | null; now?: Date }): Promise<{ average: number; count: number }> {
  const now = (input.now ?? new Date()).toISOString();
  return db.transaction(async trx => {
    // Lock the listing first: two concurrent first ratings by one user both see no previous row,
    // and FOR UPDATE cannot lock a row that does not exist yet.
    const locked = await trx.executor.selectFrom('store_listings').select('id').where('id', '=', input.listingId).forUpdate().executeTakeFirst();
    if (!locked) throw new StoreError('not_found');
    const installed = await trx.executor.selectFrom('store_installs').select('listing_id')
      .where('listing_id', '=', input.listingId).where('owner_clerk_id', '=', input.userId).executeTakeFirst();
    if (!installed) throw new StoreError('forbidden');
    const previous = await trx.executor.selectFrom('store_ratings').select('rating')
      .where('listing_id', '=', input.listingId).where('user_id', '=', input.userId).forUpdate().executeTakeFirst();
    await trx.executor.insertInto('store_ratings')
      .values({ listing_id: input.listingId, user_id: input.userId, rating: input.rating, review: input.review, updated_at: now })
      .onConflict(oc => oc.columns(['listing_id', 'user_id']).doUpdateSet({ rating: input.rating, review: input.review, updated_at: now }))
      .execute();
    const delta = input.rating - (previous?.rating ?? 0);
    const row = await trx.executor.updateTable('store_listings')
      .set(eb => ({ rating_sum: eb('rating_sum', '+', delta), rating_count: eb('rating_count', '+', previous ? 0 : 1), revision: eb('revision', '+', 1) }))
      .where('id', '=', input.listingId)
      .returning(['rating_sum', 'rating_count']).executeTakeFirstOrThrow();
    return { average: row.rating_count > 0 ? Math.round((row.rating_sum / row.rating_count) * 10) / 10 : 0, count: row.rating_count };
  });
}

export async function listStoreReviews(db: PlatformDB, listingId: string, cursor: string | undefined): Promise<StoreReviewPage> {
  let offset = 0;
  if (cursor) {
    const parsed = /^o(\d{1,4})$/.exec(cursor);
    if (!parsed) throw new StoreError('invalid_request');
    offset = Number(parsed[1]);
    if (offset > 2000) throw new StoreError('invalid_request');
  }
  const listing = await db.executor.selectFrom('store_listings').select(['rating_sum', 'rating_count'])
    .where('id', '=', listingId).where('status', '=', 'live').where('visibility', '=', 'public').executeTakeFirst();
  if (!listing) throw new StoreError('not_found');
  const rows = await db.executor.selectFrom('store_ratings').select(['rating', 'review', 'updated_at'])
    .where('listing_id', '=', listingId).where(sql<boolean>`review IS NOT NULL AND length(review) > 0`)
    .orderBy('updated_at', 'desc').offset(offset).limit(REVIEWS_PAGE + 1).execute();
  return {
    rating: { average: listing.rating_count > 0 ? Math.round((listing.rating_sum / listing.rating_count) * 10) / 10 : 0, count: listing.rating_count },
    // Reviews carry no reviewer identity: the Store shows aggregates and text only.
    items: rows.slice(0, REVIEWS_PAGE).map(r => ({ rating: r.rating, review: r.review ?? '', updatedAt: r.updated_at })),
    nextCursor: rows.length > REVIEWS_PAGE ? `o${offset + REVIEWS_PAGE}` : null,
  };
}
