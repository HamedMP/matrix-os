import { sql } from 'kysely';
import { STORE_ANALYTICS_DEFAULT_DAYS, STORE_ANALYTICS_SOURCE_MIN, STORE_ANALYTICS_WINDOWS, StoreError, type StoreListingAnalytics } from '@matrix-os/contracts/store';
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

/** The Monday to Sunday UTC week a UTC day (its midnight, in ms) belongs to: its first and last day. */
function reportingWeek(dayMs: number): { start: number; end: number } {
  // 1 January 1970 was a Thursday, so day 4 (5 January) is the first Monday.
  const sinceMonday = (((dayMs / DAY_MS - 4) % 7) + 7) % 7;
  const start = dayMs - sinceMonday * DAY_MS;
  return { start, end: start + 6 * DAY_MS };
}

/**
 * R-PS-3 (Figma 79.19): one listing's installs over the last `days` days (UTC, today included),
 * for its publisher only. Anyone else, and a listing that does not exist, get `not_found`.
 *
 * A day is a UTC calendar day: an install belongs to the UTC date it was recorded on
 * (recordStoreInstall), `daily[].date` is that date as `YYYY-MM-DD`, and the window ends on
 * today's UTC date. `timeZone: 'UTC'` says so in the report.
 *
 * Aggregates only, read from `store_install_events` (one row per first install on a computer: a
 * day and a source, no owner) and `store_ratings`:
 * - `installs.total` and `daily`: installs per day, every day present (zero when none).
 * - `installs.change`: against the same number of days before the window, as a fraction; null when
 *   that window had no installs.
 * - `sources`: each source's share of the window's installs, largest first; the rest is "Other".
 * - `latestRatings`: the five most recent ratings, stars and text only, never who rated.
 *
 * Sources must not let a publisher place one install (Codex r9 P2-3). Reports overlap: the three
 * windows nest, and each moves a day every day, so subtracting two reports isolates whatever they
 * differ by. Two rules make every such difference harmless:
 * - Only the 7, 30 and 90 day windows exist (STORE_ANALYTICS_WINDOWS); any other is `invalid_request`.
 * - A source is counted by name per reporting week: a Monday to Sunday UTC week that has finished
 *   and lies wholly inside the window, in which that source had at least 5 installs. A finished
 *   week never changes, and it is in a report whole or not at all. Every other install is "Other":
 *   a week still running (today included), a week the window cuts, a source under 5 in its week.
 * So what any set of reports can tell about sources is week-and-source groups of 5 or more, never
 * a smaller interval or a count that grows as installs arrive. Totals per day stay exact. A 7 day
 * window never holds a whole finished week, so it names no source.
 *
 * Installs are one bounded read (at most 180 days by 6 sources), so the total, the days and the
 * sources come from one snapshot; ratings are a second (5 rows). Nothing is written.
 */
export async function getListingAnalytics(db: PlatformDB, input: { ownerId: string; listingId: string; days?: number; now?: Date }): Promise<StoreListingAnalytics> {
  const days = input.days ?? STORE_ANALYTICS_DEFAULT_DAYS;
  if (!(STORE_ANALYTICS_WINDOWS as readonly number[]).includes(days)) throw new StoreError('invalid_request');
  const owned = await db.executor.selectFrom('store_listings as l').innerJoin('store_publishers as p', 'p.id', 'l.publisher_id')
    .select('l.id').where('l.id', '=', input.listingId).where('p.owner_clerk_id', '=', input.ownerId).executeTakeFirst();
  if (!owned) throw new StoreError('not_found');

  const today = Date.parse(`${day((input.now ?? new Date()).getTime())}T00:00:00.000Z`);
  const start = today - (days - 1) * DAY_MS;
  const previousStart = start - days * DAY_MS;
  // One statement, so one snapshot: the total, the daily series and the sources are all counted
  // from these rows and always add up, whatever installs arrive meanwhile.
  const events = await db.executor.selectFrom('store_install_events').select(['day', 'source', sql<number>`count(*)::integer`.as('installs')])
    .where('listing_id', '=', owned.id).where('day', '>=', day(previousStart)).where('day', '<=', day(today)).groupBy(['day', 'source']).execute();
  const counts = new Map<string, number>();
  // Installs per reporting week and source, for the finished weeks wholly inside the window.
  const weekCounts = new Map<string, number>();
  for (const row of events) {
    counts.set(row.day, (counts.get(row.day) ?? 0) + row.installs);
    const week = reportingWeek(Date.parse(`${row.day}T00:00:00.000Z`));
    if (week.start >= start && week.end < today) weekCounts.set(`${week.start}:${row.source}`, (weekCounts.get(`${week.start}:${row.source}`) ?? 0) + row.installs);
  }
  const sourceCounts = new Map<Source, number>();
  for (const [key, installs] of weekCounts) {
    const source = key.slice(key.indexOf(':') + 1) as Source;
    if (installs >= STORE_ANALYTICS_SOURCE_MIN) sourceCounts.set(source, (sourceCounts.get(source) ?? 0) + installs);
  }
  const daily = Array.from({ length: days }, (_, i) => ({ date: day(start + i * DAY_MS), installs: counts.get(day(start + i * DAY_MS)) ?? 0 }));
  const total = daily.reduce((sum, d) => sum + d.installs, 0);
  let previous = 0;
  for (let i = 0; i < days; i += 1) previous += counts.get(day(previousStart + i * DAY_MS)) ?? 0;

  const named = [...sourceCounts].map(([source, installs]) => ({ source, installs }))
    .filter(row => row.source !== 'other').sort((a, b) => b.installs - a.installs || a.source.localeCompare(b.source));
  const folded = total - named.reduce((sum, row) => sum + row.installs, 0);
  const share = (installs: number) => Math.round((installs / total) * 1000) / 1000;
  const sources = total === 0 ? [] : [
    ...named.map(row => ({ label: SOURCE_LABEL[row.source], share: share(row.installs) })),
    ...(folded > 0 ? [{ label: SOURCE_LABEL.other, share: share(folded) }] : []),
  ];

  const ratings = await db.executor.selectFrom('store_ratings').select(['rating', 'review', 'updated_at'])
    .where('listing_id', '=', owned.id).orderBy('updated_at', 'desc').orderBy('user_id', 'asc').limit(5).execute();

  return {
    listingId: owned.id, days, timeZone: 'UTC',
    installs: { total, change: previous === 0 ? null : Math.min(100, Math.round(((total - previous) / previous) * 100) / 100) },
    daily, sources,
    latestRatings: ratings.map(r => ({ stars: r.rating, text: r.review && r.review.length > 0 ? r.review.slice(0, 280) : null, at: r.updated_at })),
  };
}
