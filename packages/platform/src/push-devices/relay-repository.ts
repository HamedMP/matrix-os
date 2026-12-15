/**
 * Spec 652 C3: relay sends, receipts and retention in platform Postgres.
 *
 * A relayed event is recorded as `queued` rows and committed before Expo is
 * called; `UNIQUE (event_id, device_id)` makes a repeated event a no-op across
 * platform instances. Expo is called outside every transaction, and its
 * outcomes are settled afterwards in one short transaction.
 */
import { sql, type Kysely } from 'kysely';
import { errorNameOf, logEvent } from '../structured-log.js';
import type { ExpoPushClient, ExpoReceipt, ExpoSendOutcome } from './expo-client.js';
import type { PushDevicesDatabase } from './schema.js';

type PushDb = Kysely<PushDevicesDatabase>;

const DEVICE_NOT_REGISTERED = 'DeviceNotRegistered';
/** Expo's "too many messages to this device for now": not final, so the event is sent again later. */
const MESSAGE_RATE_EXCEEDED = 'MessageRateExceeded';
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** Expo usually has a receipt ready within 15 minutes. */
export const PUSH_RECEIPT_DELAY_MS = 15 * MINUTE_MS;
/** Expo keeps receipts for about a day; older accepted sends are left to retention. */
export const PUSH_RECEIPT_MAX_AGE_MS = DAY_MS;
export const PUSH_SEND_RETENTION_MS = 7 * DAY_MS;
const RECEIPT_BATCH = 1_000;
const RECEIPT_MAX_BATCHES = 10;
const PRUNE_BATCH = 500;
const PRUNE_MAX_BATCHES = 40;

/** One of the owner's active Expo devices: the most recently seen one for its identity hash. */
export interface RelayDevice {
  deviceId: string;
  token: string;
  identityHash: string;
}

/** A matched device, with the send row this request created for it (null when the event already reached it). */
export interface QueuedRelaySend extends RelayDevice {
  sendId: string | null;
}

function inList(values: readonly string[]) {
  return sql.join(values.map((value) => sql`${value}`));
}

/**
 * The hashes among `hashes` that a computer must never reach directly (spec
 * 652 AC-21): phones another account holds, enabled or not, since the phone
 * may be signed in there now, and phones the platform removed in the last 31
 * days, since one may have left an account and then turned push off.
 */
export async function phonesBarredFromDirectSend(db: PushDb, clerkUserId: string, hashes: readonly string[]): Promise<Set<string>> {
  if (!hashes.length) return new Set();
  const result = await sql<{ identity_hash: string }>`
    SELECT identity_hash FROM push_devices
    WHERE kind = 'expo' AND clerk_user_id <> ${clerkUserId} AND identity_hash IN (${inList(hashes)})
    UNION
    SELECT identity_hash FROM push_device_removals WHERE identity_hash IN (${inList(hashes)})
  `.execute(db);
  return new Set(result.rows.map((row) => row.identity_hash));
}

/** The owner's active Expo devices for these hashes, one per hash: the most recently seen. */
export async function matchRelayDevices(db: PushDb, clerkUserId: string, hashes: readonly string[]): Promise<RelayDevice[]> {
  if (!hashes.length) return [];
  const result = await sql<{ device_id: string; token: string; identity_hash: string }>`
    SELECT DISTINCT ON (identity_hash) id AS device_id, token, identity_hash
    FROM push_devices
    WHERE clerk_user_id = ${clerkUserId} AND kind = 'expo' AND disabled_at IS NULL AND identity_hash IN (${inList(hashes)})
    ORDER BY identity_hash, last_seen_at DESC, id DESC
  `.execute(db);
  return result.rows.map((row) => ({ deviceId: row.device_id, token: row.token, identityHash: row.identity_hash }));
}

/**
 * Matches the owner's devices and records a `queued` send for each one this
 * event has not reached yet, in one statement. A device the event already
 * reached comes back with `sendId: null` and must not be sent to again.
 */
export async function queueRelaySends(db: PushDb, input: {
  clerkUserId: string; handle: string; eventId: string; hashes: readonly string[]; now: Date;
}): Promise<QueuedRelaySend[]> {
  if (!input.hashes.length) return [];
  const result = await sql<{ device_id: string; token: string; identity_hash: string; send_id: string | null }>`
    WITH matched AS (
      SELECT DISTINCT ON (identity_hash) id, token, identity_hash
      FROM push_devices
      WHERE clerk_user_id = ${input.clerkUserId} AND kind = 'expo' AND disabled_at IS NULL
        AND identity_hash IN (${inList(input.hashes)})
      ORDER BY identity_hash, last_seen_at DESC, id DESC
    ), inserted AS (
      INSERT INTO push_sends (id, clerk_user_id, handle, event_id, device_id, status, created_at)
      SELECT gen_random_uuid(), ${input.clerkUserId}, ${input.handle}, ${input.eventId}, id, 'queued', ${input.now}
      FROM matched
      ON CONFLICT (event_id, device_id) DO NOTHING
      RETURNING id, device_id
    )
    SELECT matched.id AS device_id, matched.token, matched.identity_hash, inserted.id AS send_id
    FROM matched LEFT JOIN inserted ON inserted.device_id = matched.id
  `.execute(db);
  return result.rows.map((row) => ({
    deviceId: row.device_id, token: row.token, identityHash: row.identity_hash, sendId: row.send_id,
  }));
}

/**
 * Disables devices Expo reported as `DeviceNotRegistered`, unless the device
 * registered again after `sentAt`: a fresh registration proves the token works.
 */
export async function disableUnregisteredDevices(db: PushDb, deviceIds: readonly string[], sentAt: Date, now: Date): Promise<number> {
  if (!deviceIds.length) return 0;
  const result = await sql<{ id: string }>`
    UPDATE push_devices SET disabled_at = ${now}
    WHERE id IN (${inList(deviceIds)}) AND disabled_at IS NULL AND last_seen_at <= ${sentAt}
    RETURNING id
  `.execute(db);
  return result.rows.length;
}

/**
 * Records Expo's answer for each queued send in one transaction: a ticket marks
 * it `accepted`, a refusal or unreadable answer marks it `error` (final, never
 * resent), and a send that never reached Expo is deleted so a retry of the
 * event can send it.
 */
export async function settleRelaySends(db: PushDb, input: {
  sends: ReadonlyArray<{ sendId: string; deviceId: string; outcome: ExpoSendOutcome }>; sentAt: Date; now: Date;
}): Promise<void> {
  if (!input.sends.length) return;
  await db.transaction().execute(async (trx) => {
    for (const { sendId, outcome } of input.sends) {
      // Dropped rather than recorded, so a retry of the event sends to this device again.
      if (outcome.status === 'unsent' || isRetryableExpoError(outcome)) {
        await trx.deleteFrom('push_sends').where('id', '=', sendId).where('status', '=', 'queued').execute();
        continue;
      }
      await trx.updateTable('push_sends')
        .set(outcome.status === 'ok' ? { status: 'accepted', ticket_id: outcome.ticketId } : { status: 'error' })
        .where('id', '=', sendId).where('status', '=', 'queued')
        .execute();
    }
    await disableUnregisteredDevices(trx, input.sends
      .filter(({ outcome }) => outcome.status === 'error' && outcome.error === DEVICE_NOT_REGISTERED)
      .map(({ deviceId }) => deviceId), input.sentAt, input.now);
  });
}

export function isDeviceNotRegistered(outcome: ExpoSendOutcome | ExpoReceipt): boolean {
  return outcome.status === 'error' && outcome.error === DEVICE_NOT_REGISTERED;
}

/** Expo refused the message for now, not for good: the computer should retry the event after a wait. */
export function isRetryableExpoError(outcome: ExpoSendOutcome): boolean {
  return outcome.status === 'error' && outcome.error === MESSAGE_RATE_EXCEEDED;
}

export interface PushReceiptPassResult {
  /** Receipts Expo answered and this pass recorded. */
  checked: number;
  /** Devices disabled because a receipt said `DeviceNotRegistered`. */
  disabled: number;
  /** Sends deleted by the 7-day retention. */
  pruned: number;
}

type ReceiptClient = Pick<ExpoPushClient, 'getReceipts'>;

async function checkReceipts(db: PushDb, expo: ReceiptClient, now: Date, shouldStop: () => boolean) {
  const newest = new Date(now.getTime() - PUSH_RECEIPT_DELAY_MS);
  const oldest = new Date(now.getTime() - PUSH_RECEIPT_MAX_AGE_MS);
  let cursor: { createdAt: Date; id: string } | undefined;
  let checked = 0;
  let disabled = 0;
  for (let batch = 0; batch < RECEIPT_MAX_BATCHES && !shouldStop(); batch += 1) {
    const after = cursor ? sql`AND (created_at, id) > (${cursor.createdAt}, ${cursor.id})` : sql``;
    const rows = (await sql<{ id: string; ticket_id: string; created_at: Date }>`
      SELECT id, ticket_id, created_at FROM push_sends
      WHERE status = 'accepted' AND ticket_id IS NOT NULL AND created_at > ${oldest} AND created_at <= ${newest} ${after}
      ORDER BY created_at, id
      LIMIT ${RECEIPT_BATCH}
    `.execute(db)).rows;
    if (!rows.length) break;
    const last = rows[rows.length - 1]!;
    cursor = { createdAt: new Date(last.created_at), id: last.id };
    let receipts: Map<string, ExpoReceipt>;
    try {
      receipts = await expo.getReceipts(rows.map((row) => row.ticket_id));
    } catch (error: unknown) {
      // The sends stay `accepted`, so the next pass asks again.
      logEvent('WARNING', 'push_relay.receipts_unavailable', { errorName: errorNameOf(error) });
      break;
    }
    const answered = rows.flatMap((row) => {
      const receipt = receipts.get(row.ticket_id);
      return receipt ? [{ id: row.id, receipt }] : [];
    });
    if (answered.length) {
      disabled += await db.transaction().execute(async (trx) => {
        const ok = answered.filter(({ receipt }) => receipt.status === 'ok').map(({ id }) => id);
        const failed = answered.filter(({ receipt }) => receipt.status === 'error').map(({ id }) => id);
        const gone = answered.filter(({ receipt }) => isDeviceNotRegistered(receipt)).map(({ id }) => id);
        if (ok.length) await sql`UPDATE push_sends SET status = 'receipt_ok' WHERE id IN (${inList(ok)}) AND status = 'accepted'`.execute(trx);
        if (failed.length) {
          await sql`UPDATE push_sends SET status = 'receipt_error' WHERE id IN (${inList(failed)}) AND status = 'accepted'`.execute(trx);
        }
        if (!gone.length) return 0;
        // A device that registered again after the failed send keeps working.
        const result = await sql<{ id: string }>`
          UPDATE push_devices AS device SET disabled_at = ${now}
          FROM push_sends AS send
          WHERE send.id IN (${inList(gone)}) AND device.id = send.device_id
            AND device.disabled_at IS NULL AND device.last_seen_at <= send.created_at
          RETURNING device.id
        `.execute(trx);
        return new Set(result.rows.map((row) => row.id)).size;
      });
      checked += answered.length;
    }
    if (rows.length < RECEIPT_BATCH) break;
  }
  return { checked, disabled };
}

async function pruneSends(db: PushDb, now: Date, shouldStop: () => boolean): Promise<number> {
  const before = new Date(now.getTime() - PUSH_SEND_RETENTION_MS);
  let pruned = 0;
  for (let batch = 0; batch < PRUNE_MAX_BATCHES && !shouldStop(); batch += 1) {
    const result = await sql<{ id: string }>`
      DELETE FROM push_sends WHERE id IN (
        SELECT id FROM push_sends WHERE created_at < ${before} ORDER BY created_at LIMIT ${PRUNE_BATCH})
      RETURNING id
    `.execute(db);
    pruned += result.rows.length;
    if (result.rows.length < PRUNE_BATCH) break;
  }
  return pruned;
}

/**
 * One receipt pass: checks Expo receipts for accepted sends between 15 minutes
 * and a day old, disables devices Expo no longer reaches, and deletes sends
 * older than 7 days. Bounded batches; `shouldStop` ends the pass early. An Expo
 * failure leaves receipts for the next pass and still prunes.
 */
export async function runPushReceiptPass(db: PushDb, expo: ReceiptClient, now: Date,
  shouldStop: () => boolean = () => false): Promise<PushReceiptPassResult> {
  const receipts = await checkReceipts(db, expo, now, shouldStop);
  const pruned = await pruneSends(db, now, shouldStop);
  return { ...receipts, pruned };
}
