import { sql } from 'kysely';
import { STORE_ANALYTICS_DEFAULT_DAYS, STORE_ANALYTICS_SOURCE_MIN, StoreError, type StoreListingAnalytics } from '@matrix-os/contracts/store';
import type { PlatformDB } from '../db.js';
import type { StoreInstallEventsTable } from './tables.js';

type Source = StoreInstallEventsTable['source'];

/** What a publisher reads for each recorded source. `other` is also where small sources are folded. */
const SOURCE_LABEL: Record<Source, string> = {
  search: 'Search',
  category: 'Category pages',
  made_for_you: 'Made for you',
  link: 'Your link',
  org: 'Your organization',
  other: 'Other',
};

const DAY_MS = 24 * 60 * 60 * 1000;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * R-PS-3 (Figma 79.19): one listing's installs over the last `days` days (UTC, today included),
 * for its publisher only. Anyone else, and a listing that does not exist, get `not_found`.
 *
 * Aggregates only, read from `store_install_events` (one row per first install on a computer: a
 * day and a source, no owner) and `store_ratings`:
 * - `installs.total` and `daily`: installs per day, every day present (zero when none).
 * - `installs.change`: against the same number of days before the window, as a fraction; null when
 *   that window had no installs.
 * - `sources`: each source's share of the window's installs, largest first. A source with fewer
 *   than 5 installs is folded into "Other", so a single install is never tied to where it came from.
 * - `latestRatings`: the five most recent ratings, stars and text only, never who rated.
 *
 * Three bounded reads (at most 180 day rows, 6 sources, 5 ratings); nothing is written.
 */
export async function getListingAnalytics(db: PlatformDB, input: { ownerId: string; listingId: string; days?: number; now?: Date }): Promise<StoreListingAnalytics> {
  const days = input.days ?? STORE_ANALYTICS_DEFAULT_DAYS;
  const owned = await db.executor.selectFrom('store_listings as l').innerJoin('store_publishers as p', 'p.id', 'l.publisher_id')
    .select('l.id').where('l.id', '=', input.listingId).where('p.owner_clerk_id', '=', input.ownerId).executeTakeFirst();
  if (!owned) throw new StoreError('not_found');

  const today = Date.parse(`${day((input.now ?? new Date()).getTime())}T00:00:00.000Z`);
  const start = today - (days - 1) * DAY_MS;
  const previousStart = start - days * DAY_MS;
  const byDay = await db.executor.selectFrom('store_install_events').select(['day', sql<number>`count(*)::integer`.as('installs')])
    .where('listing_id', '=', owned.id).where('day', '>=', day(previousStart)).where('day', '<=', day(today)).groupBy('day').execute();
  const counts = new Map(byDay.map(row => [row.day, row.installs]));
  const daily = Array.from({ length: days }, (_, i) => ({ date: day(start + i * DAY_MS), installs: counts.get(day(start + i * DAY_MS)) ?? 0 }));
  const total = daily.reduce((sum, d) => sum + d.installs, 0);
  let previous = 0;
  for (let i = 0; i < days; i += 1) previous += counts.get(day(previousStart + i * DAY_MS)) ?? 0;

  const bySource = await db.executor.selectFrom('store_install_events').select(['source', sql<number>`count(*)::integer`.as('installs')])
    .where('listing_id', '=', owned.id).where('day', '>=', day(start)).where('day', '<=', day(today)).groupBy('source').execute();
  const named = bySource.filter(row => row.source !== 'other' && row.installs >= STORE_ANALYTICS_SOURCE_MIN).sort((a, b) => b.installs - a.installs || a.source.localeCompare(b.source));
  const folded = total - named.reduce((sum, row) => sum + row.installs, 0);
  const share = (installs: number) => Math.round((installs / total) * 1000) / 1000;
  const sources = total === 0 ? [] : [
    ...named.map(row => ({ label: SOURCE_LABEL[row.source], share: share(row.installs) })),
    ...(folded > 0 ? [{ label: SOURCE_LABEL.other, share: share(folded) }] : []),
  ];

  const ratings = await db.executor.selectFrom('store_ratings').select(['rating', 'review', 'updated_at'])
    .where('listing_id', '=', owned.id).orderBy('updated_at', 'desc').orderBy('user_id', 'asc').limit(5).execute();

  return {
    listingId: owned.id, days,
    installs: { total, change: previous === 0 ? null : Math.min(100, Math.round(((total - previous) / previous) * 100) / 100) },
    daily, sources,
    latestRatings: ratings.map(r => ({ stars: r.rating, text: r.review && r.review.length > 0 ? r.review.slice(0, 280) : null, at: r.updated_at })),
  };
}
