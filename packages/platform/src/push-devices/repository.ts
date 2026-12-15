import { createHash, randomUUID } from 'node:crypto';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { PushDevicesDatabase } from './schema.js';

/** Active devices one Clerk user may hold; registering one more disables the least recently seen. */
export const PUSH_DEVICE_MAX_ACTIVE = 16;
export const PUSH_REGISTRATIONS_PER_HOUR = 30;
export const PUSH_RATE_HOUR_MS = 60 * 60_000;

const DAY_MS = 24 * PUSH_RATE_HOUR_MS;
export const PUSH_DEVICE_UNSEEN_DISABLE_MS = 120 * DAY_MS;
export const PUSH_DEVICE_DISABLED_DELETE_MS = 30 * DAY_MS;
export const PUSH_RATE_WINDOW_RETENTION_MS = 2 * PUSH_RATE_HOUR_MS;
/**
 * How long a removed phone stays barred from direct sends (spec 652 AC-21). A computer lists only
 * phones it saw in the last 30 days, and a phone that left an account stops reaching that account's
 * computer before the platform removes its row, so the mark outlasts every stale listing.
 */
export const PUSH_DEVICE_REMOVAL_MARK_MS = 31 * DAY_MS;
const SWEEP_BATCH = 500;
const SWEEP_MAX_BATCHES = 40;

type PushDb = Kysely<PushDevicesDatabase>;

/** Lowercase hex SHA-256 of the UTF-8 bytes of a phone's push identity (the spec 652 identity hash). */
export function pushIdentityHash(identity: string): string {
  return createHash('sha256').update(identity, 'utf8').digest('hex');
}

export function pushRegisterRateScope(clerkUserId: string): string {
  return `register:${clerkUserId}`;
}

/**
 * Counts one event in the fixed window containing `now` and reports whether it
 * stays within `limit`. One statement, so concurrent platform instances share
 * the same count; the window start is a pure function of `now` and `windowMs`.
 * Callers must give each window length its own scope string: windows of
 * different lengths can share a start time.
 */
export async function consumePushRateWindow(db: PushDb, input: {
  scope: string;
  limit: number;
  windowMs: number;
  now: Date;
}): Promise<boolean> {
  const windowStart = new Date(Math.floor(input.now.getTime() / input.windowMs) * input.windowMs);
  const result = await sql<{ count: number }>`
    INSERT INTO push_rate_windows (scope, window_start, count) VALUES (${input.scope}, ${windowStart}, 1)
    ON CONFLICT (scope, window_start) DO UPDATE SET count = push_rate_windows.count + 1
    RETURNING count
  `.execute(db);
  const count = result.rows[0]?.count;
  if (typeof count !== 'number') throw new Error('Push rate window returned no count');
  return count <= input.limit;
}

export interface ExpoPushDeviceRegistration {
  clerkUserId: string;
  token: string;
  identity: string;
  platform: 'ios' | 'android';
  label: string;
  appVersion?: string;
}

/**
 * Upserts an Expo device and enforces the active-device cap in one transaction.
 * The last signed-in registrant owns a token: a conflicting row moves to this
 * user, takes the new identity hash and is re-enabled. A per-user advisory lock
 * serializes concurrent registrations so the cap is exact.
 */
export async function registerExpoPushDevice(db: PushDb, input: ExpoPushDeviceRegistration, now: Date): Promise<{ id: string }> {
  const identityHash = pushIdentityHash(input.identity);
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`push-devices:${input.clerkUserId}`}, 0))`.execute(trx);
    const upserted = await sql<{ id: string }>`
      INSERT INTO push_devices (id, clerk_user_id, kind, token, identity_hash, platform, label, app_version, created_at, last_seen_at)
      VALUES (${randomUUID()}, ${input.clerkUserId}, 'expo', ${input.token}, ${identityHash}, ${input.platform},
        ${input.label}, ${input.appVersion ?? null}, ${now}, ${now})
      ON CONFLICT (kind, token) DO UPDATE SET
        clerk_user_id = EXCLUDED.clerk_user_id,
        identity_hash = EXCLUDED.identity_hash,
        platform = EXCLUDED.platform,
        label = EXCLUDED.label,
        app_version = EXCLUDED.app_version,
        last_seen_at = EXCLUDED.last_seen_at,
        disabled_at = NULL
      RETURNING id
    `.execute(trx);
    const id = upserted.rows[0]?.id;
    if (!id) throw new Error('Push device upsert returned no row');
    // The outer owner/active predicates are re-checked on rows another
    // transaction changed meanwhile, so a token just taken by another user is
    // never disabled on its new owner's behalf.
    await sql`
      UPDATE push_devices SET disabled_at = ${now}
      WHERE clerk_user_id = ${input.clerkUserId} AND disabled_at IS NULL AND id IN (
        SELECT id FROM push_devices
        WHERE clerk_user_id = ${input.clerkUserId} AND disabled_at IS NULL AND id <> ${id}
        ORDER BY last_seen_at DESC, id DESC
        OFFSET ${PUSH_DEVICE_MAX_ACTIVE - 1}
      )
    `.execute(trx);
    return { id };
  });
}

export interface PushDeviceSummary {
  id: string;
  kind: 'expo' | 'webpush';
  platform: string;
  label: string;
  appVersion: string | null;
  createdAt: string;
  lastSeenAt: string;
}

/** Active devices only, newest first. Never selects a token or identity hash. */
export async function listActivePushDevices(db: PushDb, clerkUserId: string): Promise<PushDeviceSummary[]> {
  const rows = await db.selectFrom('push_devices')
    .select(['id', 'kind', 'platform', 'label', 'app_version', 'created_at', 'last_seen_at'])
    .where('clerk_user_id', '=', clerkUserId)
    .where('disabled_at', 'is', null)
    .orderBy('last_seen_at', 'desc')
    .orderBy('id', 'desc')
    .limit(PUSH_DEVICE_MAX_ACTIVE)
    .execute();
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    platform: row.platform,
    label: row.label,
    appVersion: row.app_version,
    createdAt: new Date(row.created_at).toISOString(),
    lastSeenAt: new Date(row.last_seen_at).toISOString(),
  }));
}

/** Deletes the caller's own Expo row for `token`, if any. Idempotent. */
/**
 * Marks removed phones (spec 652 AC-21). `removed` is a data-modifying CTE that returns the deleted
 * rows' `identity_hash`: the delete and its marks run as one statement. A later time never shortens a mark.
 */
function deleteMarkingRemoved(removed: RawBuilder<unknown>, now: Date) {
  return sql`
    WITH removed AS (${removed}),
    marked AS (
      INSERT INTO push_device_removals (identity_hash, removed_at)
      SELECT DISTINCT identity_hash, ${now}::timestamptz FROM removed WHERE identity_hash IS NOT NULL
      ON CONFLICT (identity_hash) DO UPDATE SET removed_at = GREATEST(push_device_removals.removed_at, EXCLUDED.removed_at)
    )
    SELECT id FROM removed
  `;
}

/** Sign-out or turning push off on the last computer: removes the row and marks the phone removed. */
export async function deleteExpoPushDevice(db: PushDb, clerkUserId: string, token: string, now: Date): Promise<void> {
  await deleteMarkingRemoved(sql`
    DELETE FROM push_devices WHERE clerk_user_id = ${clerkUserId} AND kind = 'expo' AND token = ${token}
    RETURNING id, identity_hash
  `, now).execute(db);
}

/**
 * Account erasure: every device, every relay send and the registration counter
 * for one Clerk user. Sends go by owner too: a send's device may since have
 * moved to whoever signed in on that phone next. The erased phones keep only
 * their removal marks, which name no account.
 */
export async function erasePushDeviceOwnerData(db: PushDb, clerkUserId: string, now: Date): Promise<void> {
  await db.deleteFrom('push_sends').where('clerk_user_id', '=', clerkUserId).execute();
  await deleteMarkingRemoved(sql`
    DELETE FROM push_devices WHERE clerk_user_id = ${clerkUserId} RETURNING id, identity_hash
  `, now).execute(db);
  await db.deleteFrom('push_rate_windows').where('scope', '=', pushRegisterRateScope(clerkUserId)).execute();
}

export interface PushDeviceSweepResult {
  disabled: number;
  deleted: number;
  rateWindows: number;
  removals: number;
}

async function inBatches(run: () => Promise<number>, shouldStop: () => boolean): Promise<number> {
  let total = 0;
  for (let batch = 0; batch < SWEEP_MAX_BATCHES && !shouldStop(); batch += 1) {
    const affected = await run();
    total += affected;
    if (affected < SWEEP_BATCH) break;
  }
  return total;
}

// RETURNING keeps the count exact on every driver; a batch returns at most SWEEP_BATCH rows.
function affectedRows(result: { rows: unknown[] }): number {
  return result.rows.length;
}

/**
 * Retention (spec 652 Resource management): disable devices unseen for 120
 * days, delete devices disabled for 30 days or more (marking them removed),
 * drop rate windows older than 2 hours and removal marks 31 days old. Bounded
 * batches; `shouldStop` ends the pass early.
 */
export async function sweepPushDevices(db: PushDb, now: Date, shouldStop: () => boolean = () => false): Promise<PushDeviceSweepResult> {
  const unseenBefore = new Date(now.getTime() - PUSH_DEVICE_UNSEEN_DISABLE_MS);
  const disabledBefore = new Date(now.getTime() - PUSH_DEVICE_DISABLED_DELETE_MS);
  const windowsBefore = new Date(now.getTime() - PUSH_RATE_WINDOW_RETENTION_MS);
  const marksBefore = new Date(now.getTime() - PUSH_DEVICE_REMOVAL_MARK_MS);
  const disabled = await inBatches(async () => affectedRows(await sql`
    UPDATE push_devices SET disabled_at = ${now}
    WHERE disabled_at IS NULL AND last_seen_at <= ${unseenBefore} AND id IN (
      SELECT id FROM push_devices WHERE disabled_at IS NULL AND last_seen_at <= ${unseenBefore}
      ORDER BY last_seen_at LIMIT ${SWEEP_BATCH})
    RETURNING id
  `.execute(db)), shouldStop);
  const deleted = await inBatches(async () => affectedRows(await deleteMarkingRemoved(sql`
    DELETE FROM push_devices WHERE id IN (
      SELECT id FROM push_devices WHERE disabled_at IS NOT NULL AND disabled_at <= ${disabledBefore}
      ORDER BY disabled_at LIMIT ${SWEEP_BATCH})
    RETURNING id, identity_hash
  `, now).execute(db)), shouldStop);
  const rateWindows = await inBatches(async () => affectedRows(await sql`
    DELETE FROM push_rate_windows WHERE (scope, window_start) IN (
      SELECT scope, window_start FROM push_rate_windows WHERE window_start < ${windowsBefore}
      ORDER BY window_start LIMIT ${SWEEP_BATCH})
    RETURNING scope
  `.execute(db)), shouldStop);
  const removals = await inBatches(async () => affectedRows(await sql`
    DELETE FROM push_device_removals WHERE identity_hash IN (
      SELECT identity_hash FROM push_device_removals WHERE removed_at <= ${marksBefore}
      ORDER BY removed_at LIMIT ${SWEEP_BATCH})
    RETURNING identity_hash
  `.execute(db)), shouldStop);
  return { disabled, deleted, rateWindows, removals };
}
