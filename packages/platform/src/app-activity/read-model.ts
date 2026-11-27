import { sql } from 'kysely';
import type { AnyDb } from './schema.js';
import { z } from 'zod/v4';
import { APP_SHARE_REFERRERS_MAX, type AppShareActivityPeopleResponse, type AppShareActivityResponse }
  from '@matrix-os/contracts/app-share-activity';
import { activityDay } from './signals.js';

const DAY_MS = 86_400_000;
const CursorSchema = z.strictObject({ at: z.iso.datetime(), source: z.enum(['org', 'invited']), viewer: z.string().min(1).max(255) });

/** Every query is keyed by the authenticated owner and that owner's app ref; nothing else is reachable. */
export interface OwnerApp { ownerId: string; appRef: string }

export async function readAppShareActivity(db: AnyDb, app: OwnerApp, rangeDays: 7 | 30 | 90, now: Date):
  Promise<AppShareActivityResponse> {
  const days = Array.from({ length: rangeDays }, (_, index) =>
    activityDay(new Date(now.getTime() - (rangeDays - 1 - index) * DAY_MS)));
  const from = days[0]!;
  const daily = await sql<{ day: string; source: 'org' | 'invited' | 'public'; opens: string; unique_visitors: number; unique_capped: boolean }>`
    SELECT to_char(day, 'YYYY-MM-DD') AS day, source, opens, unique_visitors, unique_capped
    FROM app_share_activity_daily
    WHERE owner_id = ${app.ownerId} AND app_ref = ${app.appRef} AND day >= ${from}::date`.execute(db);
  const byDay = new Map(days.map((day) => [day, { day, org: 0, invited: 0, public: 0 }]));
  const totals = { org: 0, invited: 0, public: 0 };
  let publicUnique = 0;
  let publicCapped = false;
  for (const row of daily.rows) {
    const entry = byDay.get(row.day);
    if (!entry) continue;
    const opens = Number(row.opens);
    entry[row.source] += opens;
    totals[row.source] += opens;
    if (row.source === 'public') {
      publicUnique += Number(row.unique_visitors);
      publicCapped ||= row.unique_capped;
    }
  }
  const people = await sql<{ source: 'org' | 'invited'; count: string }>`
    SELECT source, count(*) AS count FROM app_share_viewer_stats
    WHERE owner_id = ${app.ownerId} AND app_ref = ${app.appRef} AND last_at >= ${from}::date
    GROUP BY source`.execute(db);
  const unique = { org: 0, invited: 0, public: publicUnique, publicCapped };
  for (const row of people.rows) unique[row.source] = Number(row.count);
  const referrers = await sql<{ host: string; views: string }>`
    SELECT referrer_host AS host, sum(views) AS views FROM app_share_referrer_daily
    WHERE owner_id = ${app.ownerId} AND app_ref = ${app.appRef} AND day >= ${from}::date
    GROUP BY referrer_host ORDER BY sum(views) DESC, referrer_host ASC
    LIMIT ${APP_SHARE_REFERRERS_MAX}`.execute(db);
  return {
    rangeDays,
    series: [...byDay.values()],
    totals,
    unique,
    referrers: referrers.rows.map((row) => ({ host: row.host, views: Number(row.views) })),
  };
}

export class InvalidActivityCursorError extends Error {
  constructor() {
    super('Invalid activity cursor');
    this.name = 'InvalidActivityCursorError';
  }
}

function decodeCursor(raw: string): z.infer<typeof CursorSchema> {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch (error: unknown) {
    if (error instanceof SyntaxError) throw new InvalidActivityCursorError();
    throw error;
  }
  const parsed = CursorSchema.safeParse(value);
  if (!parsed.success) throw new InvalidActivityCursorError();
  return parsed.data;
}

/**
 * Named viewers, most recent first. Names come from existing records only:
 * the platform profile for members, the invited address for email viewers.
 */
export async function readAppSharePeople(db: AnyDb, app: OwnerApp, page: { limit: number; cursor?: string }):
  Promise<AppShareActivityPeopleResponse> {
  const after = page.cursor ? decodeCursor(page.cursor) : null;
  const keyset = after
    ? sql`AND (v.last_at, v.source, v.viewer_id) < (${new Date(after.at)}::timestamptz, ${after.source}, ${after.viewer})`
    : sql``;
  const rows = await sql<{ source: 'org' | 'invited'; viewer_id: string; opens: string; last_at: Date; display_name: string | null }>`
    SELECT v.source, v.viewer_id, v.opens, v.last_at,
      CASE WHEN v.source = 'org' THEN u.display_name ELSE invited.display_email END AS display_name
    FROM app_share_viewer_stats v
    LEFT JOIN users u ON v.source = 'org' AND u.clerk_id = v.viewer_id
    LEFT JOIN LATERAL (
      SELECT i.display_email FROM public_sites s
      JOIN public_site_viewer_grants g ON g.site_id = s.id AND g.clerk_user_id = v.viewer_id AND g.revoked_at IS NULL
      JOIN public_site_email_invitations i ON i.id = g.invitation_id
      WHERE v.source = 'invited' AND s.owner_id = v.owner_id AND 'vps:' || s.machine_id || '/' || s.app_slug = v.app_ref
      ORDER BY g.granted_at DESC LIMIT 1
    ) invited ON true
    WHERE v.owner_id = ${app.ownerId} AND v.app_ref = ${app.appRef} ${keyset}
    ORDER BY v.last_at DESC, v.source DESC, v.viewer_id DESC
    LIMIT ${page.limit + 1}`.execute(db);
  const visible = rows.rows.slice(0, page.limit);
  const last = visible.at(-1);
  return {
    people: visible.map((row) => ({
      source: row.source,
      displayName: row.display_name ? row.display_name.slice(0, 254) : null,
      opens: Number(row.opens),
      lastOpenedAt: new Date(row.last_at).toISOString(),
    })),
    ...(rows.rows.length > page.limit && last ? { nextCursor: Buffer.from(JSON.stringify({
      at: new Date(last.last_at).toISOString(), source: last.source, viewer: last.viewer_id,
    })).toString('base64url') } : {}),
  };
}
