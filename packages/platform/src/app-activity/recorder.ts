import { randomBytes } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { AnyDb, AppActivityDatabase, AppShareSource, AppShareViewerSource } from './schema.js';
import { activityDay, appShareRef, DIRECT_REFERRER, isKnownBotUserAgent, normalizeReferrerHost, OTHER_REFERRER,
  siteAppShareRef, visitorHash } from './signals.js';

export const PUBLIC_UNIQUE_DAILY_CAP = 10_000;
export const REFERRER_HOSTS_DAILY_CAP = 200;
const DEFAULT_MAX_IN_FLIGHT = 32;
const SALT_CACHE_DAYS = 2;

type Executor = Kysely<AppActivityDatabase> | Transaction<AppActivityDatabase>;

interface DailyKey { ownerId: string; appRef: string; day: string; source: AppShareSource }

/**
 * Upserts one open. The row stays locked until the caller's transaction ends,
 * which serializes the per-day unique and referrer caps for this app.
 */
async function bumpDaily(db: Executor, key: DailyKey) {
  return db.insertInto('app_share_activity_daily')
    .values({ owner_id: key.ownerId, app_ref: key.appRef, day: key.day, source: key.source, opens: 1 })
    .onConflict((conflict) => conflict.columns(['owner_id', 'app_ref', 'day', 'source'])
      .doUpdateSet({ opens: sql`app_share_activity_daily.opens + 1` }))
    .returning(['unique_visitors', 'unique_capped'])
    .executeTakeFirstOrThrow();
}

async function bumpViewer(db: Executor, input: {
  ownerId: string; appRef: string; source: AppShareViewerSource; viewerId: string; organizationId: string | null; at: Date;
}): Promise<void> {
  await db.insertInto('app_share_viewer_stats').values({
    owner_id: input.ownerId, app_ref: input.appRef, source: input.source, viewer_id: input.viewerId,
    organization_id: input.organizationId, opens: 1, first_at: input.at, last_at: input.at,
  }).onConflict((conflict) => conflict.columns(['owner_id', 'app_ref', 'source', 'viewer_id']).doUpdateSet({
    opens: sql`app_share_viewer_stats.opens + 1`,
    last_at: sql`GREATEST(app_share_viewer_stats.last_at, excluded.last_at)`,
    organization_id: sql`excluded.organization_id`,
  })).execute();
}

export interface OrganizationOpen {
  ownerId: string;
  /** The scope's `collaboration_directory.runtime_id` and `app_id`. */
  runtimeId: string;
  appSlug: string;
  organizationId: string;
  viewerId: string;
  at: Date;
}

/** Counts one accepted member's open. The caller owns the transaction. */
export async function recordOrganizationOpen(db: Executor, open: OrganizationOpen): Promise<void> {
  if (open.viewerId === open.ownerId) return;
  const appRef = appShareRef(open.runtimeId, open.appSlug);
  await bumpDaily(db, { ownerId: open.ownerId, appRef, day: activityDay(open.at), source: 'org' });
  await bumpViewer(db, { ownerId: open.ownerId, appRef, source: 'org', viewerId: open.viewerId,
    organizationId: open.organizationId, at: open.at });
}

/**
 * Inside a launch transaction: a stats failure rolls back to the savepoint and
 * never fails the launch, while a launch rollback still drops the stats.
 */
export async function recordOrganizationOpenInLaunch(trx: AnyDb, open: OrganizationOpen): Promise<void> {
  const db = trx as unknown as Transaction<AppActivityDatabase>;
  await sql`SAVEPOINT app_share_activity`.execute(db);
  try {
    await recordOrganizationOpen(db, open);
    await sql`RELEASE SAVEPOINT app_share_activity`.execute(db);
  } catch (error: unknown) {
    await sql`ROLLBACK TO SAVEPOINT app_share_activity`.execute(db);
    console.warn('[app-activity] organization open not recorded', error instanceof Error ? error.name : 'UnknownError');
  }
}

export type SiteViewer =
  | { kind: 'invited'; viewerId: string }
  | { kind: 'public'; clientIp: string; referrer: string | undefined };

/** One successful Matrix.page render. The owner app is read from the site row when the view is written. */
export interface SiteView {
  siteId: string;
  userAgent: string | undefined;
  viewer: SiteViewer;
}

export type SiteViewOutcome = 'recorded' | 'bot' | 'dropped' | 'gone';
type SiteRow = { owner_id: string; machine_id: string; app_slug: string };

export interface SiteViewRecorder {
  /** Fire-and-forget: never throws, never delays the page. */
  record(view: SiteView): void;
  /** Awaitable form used by `record` and tests. */
  recordNow(view: SiteView): Promise<SiteViewOutcome>;
  drain(): Promise<void>;
}

export function createSiteViewRecorder(options: {
  db: AnyDb;
  now?: () => Date;
  maxInFlight?: number;
}): SiteViewRecorder {
  const db = options.db as unknown as Kysely<AppActivityDatabase>;
  const now = options.now ?? (() => new Date());
  const maxInFlight = options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;
  const salts = new Map<string, Buffer>();
  const pending = new Set<Promise<SiteViewOutcome>>();

  async function saltFor(day: string): Promise<Buffer> {
    const cached = salts.get(day);
    if (cached) return cached;
    await db.insertInto('app_share_visitor_salts').values({ day, salt: randomBytes(32), created_at: now() })
      .onConflict((conflict) => conflict.column('day').doNothing()).execute();
    const row = await db.selectFrom('app_share_visitor_salts').select('salt').where('day', '=', day).executeTakeFirstOrThrow();
    salts.set(day, row.salt);
    for (const key of salts.keys()) if (salts.size > SALT_CACHE_DAYS && key !== day) salts.delete(key);
    return row.salt;
  }

  async function write(view: SiteView): Promise<SiteViewOutcome> {
    const at = now();
    const day = activityDay(at);
    const salt = view.viewer.kind === 'public' ? await saltFor(day) : null;
    return db.transaction().execute(async (trx) => {
      await sql`SET LOCAL statement_timeout = '2s'`.execute(trx);
      await sql`SET LOCAL lock_timeout = '1s'`.execute(trx);
      const site = await sql<SiteRow>`SELECT owner_id, machine_id, app_slug FROM public_sites
        WHERE id = ${view.siteId}`.execute(trx);
      const row = site.rows[0];
      if (!row) return 'gone';
      const ownerId = row.owner_id;
      const appRef = siteAppShareRef(row.machine_id, row.app_slug);
      const key = { ownerId, appRef, day };
      if (view.viewer.kind === 'invited') {
        await bumpDaily(trx, { ...key, source: 'invited' });
        await bumpViewer(trx, { ownerId, appRef, source: 'invited', viewerId: view.viewer.viewerId, organizationId: null, at });
        return 'recorded';
      }
      const daily = await bumpDaily(trx, { ...key, source: 'public' });
      await recordUnique(trx, key, Number(daily.unique_visitors), daily.unique_capped,
        visitorHash(salt!, view.siteId, view.viewer.clientIp, view.userAgent ?? ''));
      await recordReferrer(trx, key, normalizeReferrerHost(view.viewer.referrer));
      return 'recorded';
    });
  }

  async function recordNow(view: SiteView): Promise<SiteViewOutcome> {
    if (isKnownBotUserAgent(view.userAgent)) return 'bot';
    if (pending.size >= maxInFlight) return 'dropped';
    const task = write(view);
    pending.add(task);
    try {
      return await task;
    } finally {
      pending.delete(task);
    }
  }

  return {
    recordNow,
    record(view) {
      void recordNow(view).then((outcome) => {
        if (outcome === 'dropped') console.warn('[app-activity] page view dropped: recorder at capacity');
      }, (error: unknown) => {
        console.warn('[app-activity] page view not recorded', error instanceof Error ? error.name : 'UnknownError');
      });
    },
    async drain() {
      await Promise.allSettled([...pending]);
    },
  };
}

async function recordUnique(trx: Transaction<AppActivityDatabase>, key: { ownerId: string; appRef: string; day: string },
  uniqueVisitors: number, capped: boolean, hash: string): Promise<void> {
  const where = { owner_id: key.ownerId, app_ref: key.appRef, day: key.day, source: 'public' as const };
  if (uniqueVisitors < PUBLIC_UNIQUE_DAILY_CAP) {
    const inserted = await trx.insertInto('app_share_unique_daily').values({ ...where, visitor_hash: hash })
      .onConflict((conflict) => conflict.doNothing()).returning('visitor_hash').executeTakeFirst();
    if (inserted) {
      await trx.updateTable('app_share_activity_daily').set({ unique_visitors: sql`unique_visitors + 1` })
        .where('owner_id', '=', key.ownerId).where('app_ref', '=', key.appRef)
        .where('day', '=', key.day).where('source', '=', 'public').execute();
    }
    return;
  }
  if (capped) return;
  const known = await trx.selectFrom('app_share_unique_daily').select('visitor_hash')
    .where('owner_id', '=', key.ownerId).where('app_ref', '=', key.appRef).where('day', '=', key.day)
    .where('source', '=', 'public').where('visitor_hash', '=', hash).executeTakeFirst();
  if (!known) {
    await trx.updateTable('app_share_activity_daily').set({ unique_capped: true })
      .where('owner_id', '=', key.ownerId).where('app_ref', '=', key.appRef)
      .where('day', '=', key.day).where('source', '=', 'public').execute();
  }
}

async function recordReferrer(trx: Transaction<AppActivityDatabase>, key: { ownerId: string; appRef: string; day: string },
  host: string): Promise<void> {
  const upsert = (referrerHost: string) => trx.insertInto('app_share_referrer_daily')
    .values({ owner_id: key.ownerId, app_ref: key.appRef, day: key.day, referrer_host: referrerHost, views: 1 })
    .onConflict((conflict) => conflict.columns(['owner_id', 'app_ref', 'day', 'referrer_host'])
      .doUpdateSet({ views: sql`app_share_referrer_daily.views + 1` }))
    .execute();
  if (host === DIRECT_REFERRER) {
    await upsert(host);
    return;
  }
  const existing = await trx.updateTable('app_share_referrer_daily').set({ views: sql`views + 1` })
    .where('owner_id', '=', key.ownerId).where('app_ref', '=', key.appRef).where('day', '=', key.day)
    .where('referrer_host', '=', host).returning('referrer_host').executeTakeFirst();
  if (existing) return;
  const hosts = await trx.selectFrom('app_share_referrer_daily').select((eb) => eb.fn.countAll<string>().as('count'))
    .where('owner_id', '=', key.ownerId).where('app_ref', '=', key.appRef).where('day', '=', key.day)
    .where('referrer_host', 'not in', [DIRECT_REFERRER, OTHER_REFERRER]).executeTakeFirstOrThrow();
  await upsert(Number(hosts.count) < REFERRER_HOSTS_DAILY_CAP ? host : OTHER_REFERRER);
}

/** Per-person rows end with that person's access: org membership, a stopped share or a revoked grant. */
export async function deleteOrganizationViewerStats(db: AnyDb, input:
  { organizationId: string; viewerIds?: readonly string[] } | { ownerId: string; appRef: string }): Promise<void> {
  const executor = db as unknown as Executor;
  let query = executor.deleteFrom('app_share_viewer_stats').where('source', '=', 'org');
  if ('appRef' in input) {
    query = query.where('owner_id', '=', input.ownerId).where('app_ref', '=', input.appRef);
  } else {
    if (input.viewerIds?.length === 0) return;
    query = query.where('organization_id', '=', input.organizationId);
    if (input.viewerIds) query = query.where('viewer_id', 'in', [...input.viewerIds]);
  }
  await query.execute();
}

/**
 * Invited rows for one Matrix.page site. The app ref is derived in SQL exactly
 * as `siteAppShareRef` derives it, so the site row needs no extra column.
 */
export async function deleteInvitedViewerStats(db: AnyDb, siteId: string,
  viewerIds?: readonly string[]): Promise<void> {
  if (viewerIds?.length === 0) return;
  const ids = viewerIds ? sql`AND v.viewer_id IN (${sql.join([...viewerIds])})` : sql``;
  await sql`DELETE FROM app_share_viewer_stats v USING public_sites s
    WHERE s.id = ${siteId} AND v.owner_id = s.owner_id
      AND v.app_ref = 'vps:' || s.machine_id || '/' || s.app_slug
      AND v.source = 'invited' ${ids}`.execute(db);
}

/** Everything for one owner app, used when the owner deletes the app. */
export async function deleteAppActivity(db: AnyDb, ownerId: string, appRef: string): Promise<void> {
  const executor = db as unknown as Executor;
  for (const table of ['app_share_activity_daily', 'app_share_viewer_stats', 'app_share_unique_daily',
    'app_share_referrer_daily'] as const) {
    await executor.deleteFrom(table).where('owner_id', '=', ownerId).where('app_ref', '=', appRef).execute();
  }
}

/** Account erasure: the owner's activity and every row naming them as a viewer. */
export async function eraseAppActivityForAccount(db: AnyDb, actorId: string): Promise<void> {
  const executor = db as unknown as Executor;
  for (const table of ['app_share_activity_daily', 'app_share_viewer_stats', 'app_share_unique_daily',
    'app_share_referrer_daily'] as const) {
    await executor.deleteFrom(table).where('owner_id', '=', actorId).execute();
  }
  await executor.deleteFrom('app_share_viewer_stats').where('viewer_id', '=', actorId).execute();
}
