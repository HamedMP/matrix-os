import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { StoreError, type StoreReviewPage } from '@matrix-os/contracts/store';
import type { PlatformDB } from '../db.js';

const REVIEWS_PAGE = 20;
/** The last page of reviews served starts here; no cursor is handed out past it. */
const REVIEWS_MAX_OFFSET = 2000;

/**
 * A `store_installs` row (one per listing, owner and computer) is in one of three states:
 * - delivered: the artifact was served to that computer and no install was confirmed yet
 *   (`removed_at = installed_at`, both the delivery time);
 * - installed: `removed_at IS NULL`;
 * - uninstalled: `removed_at` later than `installed_at`.
 * Only an installed row lets its owner rate (setStoreRating).
 */

/**
 * The artifact of a live version was served to this owner's computer (signedArtifactFor, after
 * the entitlement check). A row that already exists is left as it is: serving an update to an
 * installed app does not change its install.
 */
export async function recordStoreDelivery(db: PlatformDB, input: { listingId: string; versionId: string; ownerId: string; machineId: string; now?: Date }): Promise<void> {
  const now = (input.now ?? new Date()).toISOString();
  await db.executor.insertInto('store_installs')
    .values({ listing_id: input.listingId, owner_clerk_id: input.ownerId, machine_id: input.machineId, version_id: input.versionId, installed_at: now, removed_at: now })
    .onConflict(oc => oc.columns(['listing_id', 'owner_clerk_id', 'machine_id']).doNothing()).execute();
}

/**
 * A computer confirms an install (R-MY-3: its manifests stay the source of truth for what is
 * installed; this row is for analytics, update offers and who may rate). The platform accepts it
 * only for a live listing whose artifact it served to that same owner's computer; a computer that
 * was never served it is `forbidden`. A Made by Matrix app ships with the computer, so nothing is
 * served and its install is taken as reported. The count and the event move once per listing,
 * owner and computer (the first confirmation), in the same transaction as the row.
 */
export async function recordStoreInstall(db: PlatformDB, input: { listingId: string; ownerId: string; machineId: string; source: 'search' | 'category' | 'made_for_you' | 'link' | 'org' | 'other'; now?: Date }): Promise<boolean> {
  const now = (input.now ?? new Date()).toISOString();
  return db.transaction(async trx => {
    const listing = await trx.executor.selectFrom('store_listings').select(['id', 'live_version_id', 'first_party']).where('id', '=', input.listingId).where('status', '=', 'live').forUpdate().executeTakeFirst();
    if (!listing) throw new StoreError('not_found');
    const existing = await trx.executor.selectFrom('store_installs').select(['installed_at', 'removed_at'])
      .where('listing_id', '=', listing.id).where('owner_clerk_id', '=', input.ownerId).where('machine_id', '=', input.machineId)
      .forUpdate().executeTakeFirst();
    if (!existing) {
      if (!listing.first_party) throw new StoreError('forbidden');
      await trx.executor.insertInto('store_installs')
        .values({ listing_id: listing.id, owner_clerk_id: input.ownerId, machine_id: input.machineId, version_id: listing.live_version_id, installed_at: now, removed_at: null }).execute();
    } else {
      if (existing.removed_at === null) return false;
      const first = existing.removed_at === existing.installed_at;
      await trx.executor.updateTable('store_installs').set({ removed_at: null, version_id: listing.live_version_id, ...(first ? { installed_at: now } : {}) })
        .where('listing_id', '=', listing.id).where('owner_clerk_id', '=', input.ownerId).where('machine_id', '=', input.machineId).execute();
      // Installed here before, then uninstalled: installed again, counted once.
      if (!first) return false;
    }
    await trx.executor.updateTable('store_listings').set(eb => ({ install_count: eb('install_count', '+', 1) })).where('id', '=', listing.id).execute();
    await trx.executor.insertInto('store_install_events').values({ id: randomUUID(), listing_id: listing.id, version_id: listing.live_version_id, source: input.source, day: now.slice(0, 10) }).execute();
    return true;
  });
}

/**
 * A computer reports that it uninstalled the app: the row stays (the install is still counted
 * once) and stops making its owner eligible to rate. False when there was no install to end.
 */
export async function recordStoreUninstall(db: PlatformDB, input: { listingId: string; ownerId: string; machineId: string; now?: Date }): Promise<boolean> {
  const now = (input.now ?? new Date()).toISOString();
  return db.transaction(async trx => {
    const row = await trx.executor.selectFrom('store_installs').select('installed_at')
      .where('listing_id', '=', input.listingId).where('owner_clerk_id', '=', input.ownerId).where('machine_id', '=', input.machineId).where('removed_at', 'is', null)
      .forUpdate().executeTakeFirst();
    if (!row) return false;
    // Always later than installed_at, so the row never reads as "delivered, never installed".
    const removedAt = now > row.installed_at ? now : new Date(Date.parse(row.installed_at) + 1).toISOString();
    await trx.executor.updateTable('store_installs').set({ removed_at: removedAt })
      .where('listing_id', '=', input.listingId).where('owner_clerk_id', '=', input.ownerId).where('machine_id', '=', input.machineId).where('removed_at', 'is', null).execute();
    return true;
  });
}

/**
 * R-DT-5: only someone who has the app installed may rate; one rating per person per listing, editable. The upsert and
 * the aggregate change commit together, so the aggregate can never drift from the rows.
 */
export async function setStoreRating(db: PlatformDB, input: { listingId: string; userId: string; rating: number; review: string | null; now?: Date }): Promise<{ average: number; count: number }> {
  const now = (input.now ?? new Date()).toISOString();
  return db.transaction(async trx => {
    // Lock the listing first: two concurrent first ratings by one user both see no previous row,
    // and FOR UPDATE cannot lock a row that does not exist yet.
    const locked = await trx.executor.selectFrom('store_listings').select('id').where('id', '=', input.listingId).forUpdate().executeTakeFirst();
    if (!locked) throw new StoreError('not_found');
    // Installed now, on any of this person's computers: a delivery that was never confirmed and
    // an install that was since removed do not count.
    const installed = await trx.executor.selectFrom('store_installs').select('listing_id')
      .where('listing_id', '=', input.listingId).where('owner_clerk_id', '=', input.userId).where('removed_at', 'is', null).executeTakeFirst();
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
    if (offset > REVIEWS_MAX_OFFSET) throw new StoreError('invalid_request');
  }
  const nextOffset = offset + REVIEWS_PAGE;
  const listing = await db.executor.selectFrom('store_listings').select(['rating_sum', 'rating_count'])
    .where('id', '=', listingId).where('status', '=', 'live').where('visibility', '=', 'public').executeTakeFirst();
  if (!listing) throw new StoreError('not_found');
  const rows = await db.executor.selectFrom('store_ratings').select(['rating', 'review', 'updated_at'])
    .where('listing_id', '=', listingId).where(sql<boolean>`review IS NOT NULL AND length(review) > 0`)
    .orderBy('updated_at', 'desc').orderBy('user_id', 'asc').offset(offset).limit(REVIEWS_PAGE + 1).execute();
  return {
    rating: { average: listing.rating_count > 0 ? Math.round((listing.rating_sum / listing.rating_count) * 10) / 10 : 0, count: listing.rating_count },
    // Reviews carry no reviewer identity: the Store shows aggregates and text only.
    items: rows.slice(0, REVIEWS_PAGE).map(r => ({ rating: r.rating, review: r.review ?? '', updatedAt: r.updated_at })),
    // A cursor is a promise that the next request is served: none past the last supported page.
    nextCursor: rows.length > REVIEWS_PAGE && nextOffset <= REVIEWS_MAX_OFFSET ? `o${nextOffset}` : null,
  };
}
