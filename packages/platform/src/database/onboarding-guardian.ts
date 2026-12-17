import { randomBytes } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import type { PlatformDB } from '../db.js';
import { withAccountDeletionAdmission, withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import type { OnboardingGuardianStateTable } from './migrations/onboarding-guardian.js';

const DAY_MS = 86_400_000;
export const GUARDIAN_WINDOW_MS = 14 * DAY_MS;
export const GUARDIAN_RETENTION_AFTER_WINDOW_MS = 30 * DAY_MS;
export const GUARDIAN_MESSAGE_TTL_MS = 7 * DAY_MS;
export const GUARDIAN_DAILY_MESSAGE_LIMIT = 3;
export const GUARDIAN_MESSAGE_MAX_CHARS = 600;
const MAX_INCIDENT_PAGE = 200;
const MAX_USER_PAGE = 500;
const INCIDENT_CURSOR = /^(\d{1,20}):(\d{1,19})$/;

export type GuardianSurface = 'pre_vps' | 'vps';
export type GuardianMilestone = 'first_chat_ok';
export type GuardianReserveResult =
  | { ok: true; id: string }
  | { ok: false; reason: 'muted' | 'daily_limit' | 'duplicate' | 'inactive' };

export interface GuardianStateRecord {
  clerkUserId: string;
  handle: string | null;
  windowStartedAt: string;
  windowEndsAt: string;
  phaseEnteredAt: string;
  stalledSince: string | null;
  lastErrorAt: string | null;
  errorCount: number;
  muted: boolean;
  messagesToday: number;
  messagesDay: string;
  lastMessageAt: string | null;
  firstChatOkAt: string | null;
}

export interface NewGuardianIncident {
  clerkUserId: string;
  handle: string | null;
  source: string;
  ruleId: string;
  errorClass: string;
  phase: string | null;
  payload: Record<string, unknown>;
  dedupKey: string;
  receivedAt: Date;
}

export interface GuardianIncidentRecord extends Omit<NewGuardianIncident, 'receivedAt'> {
  id: string;
  receivedAt: string;
}

export interface GuardianMessageRecord {
  id: string;
  incidentId: string;
  text: string;
  createdAt: string;
  expiresAt: string;
}

export interface GuardianPage<T> {
  items: T[];
  nextCursor: string | null;
}

const newId = (prefix: 'gmsg' | 'ginc') => `${prefix}_${randomBytes(16).toString('hex')}`;
const utcDay = (iso: string) => iso.slice(0, 10);
const pageSize = (limit: number, max: number) => Math.min(Math.max(Math.trunc(limit) || 1, 1), max);

function mapState(row: Selectable<OnboardingGuardianStateTable>): GuardianStateRecord {
  return {
    clerkUserId: row.clerk_user_id,
    handle: row.handle,
    windowStartedAt: row.window_started_at,
    windowEndsAt: row.window_ends_at,
    phaseEnteredAt: row.phase_entered_at,
    stalledSince: row.stalled_since,
    lastErrorAt: row.last_error_at,
    errorCount: Number(row.error_count),
    muted: row.muted,
    messagesToday: Number(row.messages_today),
    messagesDay: row.messages_day,
    lastMessageAt: row.last_message_at,
    firstChatOkAt: row.first_chat_ok_at,
  };
}

export async function getGuardianState(db: PlatformDB, clerkUserId: string): Promise<GuardianStateRecord | undefined> {
  await db.ready;
  const row = await db.executor.selectFrom('onboarding_guardian_state').selectAll()
    .where('clerk_user_id', '=', clerkUserId).executeTakeFirst();
  return row ? mapState(row) : undefined;
}

/** Starts the 14-day window on first call only; later calls never move it. */
export async function ensureGuardianState(
  db: PlatformDB,
  input: { clerkUserId: string; now: Date; handle?: string | null },
): Promise<void> {
  await db.ready;
  const nowIso = input.now.toISOString();
  await withAccountDeletionOwnerLock(db, input.clerkUserId, async (trx, admission) => {
    if (!admission.newWorkAllowed) return;
    await trx.executor.insertInto('onboarding_guardian_state').values({
      clerk_user_id: input.clerkUserId,
      handle: input.handle ?? null,
      window_started_at: nowIso,
      window_ends_at: new Date(input.now.getTime() + GUARDIAN_WINDOW_MS).toISOString(),
      phase_entered_at: nowIso,
      stalled_since: null,
      last_error_at: null,
      messages_day: utcDay(nowIso),
      last_message_at: null,
      first_chat_ok_at: null,
    }).onConflict(oc => oc.column('clerk_user_id').doNothing()).execute();
  });
}

/** Records the first occurrence only, and only for users the Guardian tracks. */
export async function recordGuardianMilestone(
  db: PlatformDB,
  input: { clerkUserId: string; milestone: GuardianMilestone; at: Date },
): Promise<void> {
  await db.ready;
  await db.executor.updateTable('onboarding_guardian_state')
    .set({ first_chat_ok_at: input.at.toISOString() })
    .where('clerk_user_id', '=', input.clerkUserId)
    .where('first_chat_ok_at', 'is', null)
    .execute();
}

/** Returns false when the user has no guardian state. */
export async function setGuardianMuted(db: PlatformDB, clerkUserId: string, muted: boolean): Promise<boolean> {
  await db.ready;
  const row = await db.executor.updateTable('onboarding_guardian_state').set({ muted })
    .where('clerk_user_id', '=', clerkUserId).returning('clerk_user_id').executeTakeFirst();
  return row !== undefined;
}

/**
 * Reserves one user message. The message insert enforces one message per
 * incident (unique incident_id); the guarded UPDATE enforces mute, the window
 * and 3 per UTC day in its WHERE clause, so concurrent reserves serialize on
 * the state row and re-check the limit. The count resets only when the stored
 * day is strictly earlier; a late reserve stamped with an earlier day counts
 * against the stored day, so out-of-order reserves near midnight cannot exceed
 * the limit. A refused reserve removes its message
 * in the same transaction, which also holds when called inside an outer one.
 * An owner with account deletion pending is refused as `inactive`.
 */
export async function reserveGuardianMessage(
  db: PlatformDB,
  input: { clerkUserId: string; incidentId: string; surface: GuardianSurface; text: string; now: Date },
): Promise<GuardianReserveResult> {
  if (input.text.length < 1 || input.text.length > GUARDIAN_MESSAGE_MAX_CHARS) {
    throw new RangeError(`Guardian message text must be 1-${GUARDIAN_MESSAGE_MAX_CHARS} characters`);
  }
  await db.ready;
  const nowIso = input.now.toISOString();
  const day = utcDay(nowIso);
  const id = newId('gmsg');
  // The owner lock serializes with account deletion; a scheduled deletion admits no new messages.
  return withAccountDeletionOwnerLock(db, input.clerkUserId, async (trx, admission) => {
    if (!admission.newWorkAllowed) return { ok: false, reason: 'inactive' } as const;
    const inserted = await trx.executor.insertInto('onboarding_guardian_messages').values({
      id,
      clerk_user_id: input.clerkUserId,
      incident_id: input.incidentId,
      surface: input.surface,
      text: input.text,
      created_at: nowIso,
      expires_at: new Date(input.now.getTime() + GUARDIAN_MESSAGE_TTL_MS).toISOString(),
      dismissed_at: null,
      delivered_at: null,
    }).onConflict(oc => oc.column('incident_id').doNothing()).returning('id').executeTakeFirst();
    if (!inserted) return { ok: false, reason: 'duplicate' } as const;

    const counted = await trx.executor.updateTable('onboarding_guardian_state')
      .set({
        messages_today: sql<number>`CASE WHEN messages_day < ${day} THEN 1 ELSE messages_today + 1 END`,
        messages_day: sql<string>`GREATEST(messages_day, ${day})`,
        last_message_at: sql<string>`GREATEST(last_message_at, ${nowIso})`,
      })
      .where('clerk_user_id', '=', input.clerkUserId)
      .where('muted', '=', false)
      .where('window_ends_at', '>', nowIso)
      .where(eb => eb.or([
        eb('messages_day', '<', day),
        eb('messages_today', '<', GUARDIAN_DAILY_MESSAGE_LIMIT),
      ]))
      .returning('clerk_user_id')
      .executeTakeFirst();
    if (counted) return { ok: true, id } as const;

    await trx.executor.deleteFrom('onboarding_guardian_messages').where('id', '=', id).execute();
    // Classification only; the guard above is the authoritative check.
    const state = await trx.executor.selectFrom('onboarding_guardian_state').select(['muted', 'window_ends_at'])
      .where('clerk_user_id', '=', input.clerkUserId).executeTakeFirst();
    if (!state || state.window_ends_at <= nowIso) return { ok: false, reason: 'inactive' } as const;
    return { ok: false, reason: state.muted ? 'muted' : 'daily_limit' } as const;
  });
}

/** Idempotent by dedup key. Refused with AccountDeletionAdmissionError while the owner is being deleted. */
export async function insertGuardianIncident(db: PlatformDB, incident: NewGuardianIncident): Promise<'inserted' | 'duplicate'> {
  await db.ready;
  return withAccountDeletionAdmission(db, incident.clerkUserId, async (trx) => {
    const row = await trx.executor.insertInto('onboarding_guardian_incidents').values({
      id: newId('ginc'),
      clerk_user_id: incident.clerkUserId,
      handle: incident.handle,
      source: incident.source,
      rule_id: incident.ruleId,
      error_class: incident.errorClass,
      phase: incident.phase,
      payload: sql`${JSON.stringify(incident.payload)}::jsonb`,
      dedup_key: incident.dedupKey,
      received_at: incident.receivedAt.toISOString(),
    }).onConflict(oc => oc.column('dedup_key').doNothing()).returning('id').executeTakeFirst();
    return row ? 'inserted' : 'duplicate';
  });
}

/**
 * Pages incidents by (writer transaction ID, sequence). Only rows whose writer
 * transaction is older than every transaction still in progress are returned,
 * so any row committed later has a larger transaction ID than the cursor and
 * cannot be skipped. A long-running write transaction delays, never drops,
 * incidents. The cursor is `<xid>:<seq>` of the last returned row.
 */
export async function listGuardianIncidentsAfter(
  db: PlatformDB,
  cursor: string | null,
  limit: number,
): Promise<GuardianPage<GuardianIncidentRecord>> {
  const parsed = cursor === null ? null : INCIDENT_CURSOR.exec(cursor);
  if (cursor !== null && !parsed) throw new RangeError('Invalid guardian incident cursor');
  await db.ready;
  let query = db.executor.selectFrom('onboarding_guardian_incidents')
    .select(['id', 'clerk_user_id', 'handle', 'source', 'rule_id', 'error_class', 'phase', 'payload', 'dedup_key', 'received_at'])
    .select(sql<string>`insert_xid::text || ':' || seq::text`.as('cursor'))
    .where(sql<boolean>`insert_xid < pg_snapshot_xmin(pg_current_snapshot())`)
    .orderBy('insert_xid')
    .orderBy('seq')
    .limit(pageSize(limit, MAX_INCIDENT_PAGE));
  if (parsed) {
    query = query.where(sql<boolean>`(insert_xid, seq) > (${parsed[1]}::xid8, ${parsed[2]}::bigint)`);
  }
  const rows = await query.execute();
  return {
    items: rows.map(row => ({
      id: row.id,
      clerkUserId: row.clerk_user_id,
      handle: row.handle,
      source: row.source,
      ruleId: row.rule_id,
      errorClass: row.error_class,
      phase: row.phase,
      payload: row.payload,
      dedupKey: row.dedup_key,
      receivedAt: row.received_at,
    })),
    nextCursor: rows.at(-1)?.cursor ?? cursor,
  };
}

/** Users whose Guardian window is still open, paged by Clerk user ID. */
export async function listActiveGuardianUsers(
  db: PlatformDB,
  now: Date,
  limit: number,
  cursor: string | null,
): Promise<GuardianPage<GuardianStateRecord>> {
  await db.ready;
  const size = pageSize(limit, MAX_USER_PAGE);
  let query = db.executor.selectFrom('onboarding_guardian_state').selectAll()
    .where('window_ends_at', '>', now.toISOString())
    .orderBy('clerk_user_id')
    .limit(size + 1);
  if (cursor !== null) query = query.where('clerk_user_id', '>', cursor);
  const rows = await query.execute();
  const items = rows.slice(0, size).map(mapState);
  const today = utcDay(now.toISOString());
  for (const item of items) if (item.messagesDay < today) item.messagesToday = 0;
  return { items, nextCursor: rows.length > size ? items.at(-1)?.clerkUserId ?? null : null };
}

export interface GuardianStallRule {
  phase: string;
  maxDurationSeconds: number;
  severity: string;
}

/** Enabled rules only; a disabled rule (e.g. ready_without_chat before its reporter ships) never reaches the detector. */
export async function listGuardianStallRules(db: PlatformDB): Promise<GuardianStallRule[]> {
  await db.ready;
  const rows = await db.executor.selectFrom('onboarding_stall_rules')
    .select(['phase', 'max_duration_seconds', 'severity']).where('enabled', '=', true).orderBy('phase').execute();
  return rows.map(row => ({ phase: row.phase, maxDurationSeconds: Number(row.max_duration_seconds), severity: row.severity }));
}

/** Stamps the first successful VPS delivery; later calls keep the first time. */
export async function markGuardianMessageDelivered(db: PlatformDB, id: string, at: Date): Promise<void> {
  await db.ready;
  await db.executor.updateTable('onboarding_guardian_messages').set({ delivered_at: at.toISOString() })
    .where('id', '=', id).where('delivered_at', 'is', null).execute();
}

export async function getActivePreVpsMessage(
  db: PlatformDB,
  clerkUserId: string,
  now: Date,
): Promise<GuardianMessageRecord | undefined> {
  await db.ready;
  const row = await db.executor.selectFrom('onboarding_guardian_messages')
    .select(['id', 'incident_id', 'text', 'created_at', 'expires_at'])
    .where('clerk_user_id', '=', clerkUserId)
    .where('surface', '=', 'pre_vps')
    .where('dismissed_at', 'is', null)
    .where('expires_at', '>', now.toISOString())
    .orderBy('created_at', 'desc')
    .executeTakeFirst();
  return row
    ? { id: row.id, incidentId: row.incident_id, text: row.text, createdAt: row.created_at, expiresAt: row.expires_at }
    : undefined;
}

/** Dismisses the caller's own undismissed message; false when it is missing, foreign or already dismissed. */
export async function dismissGuardianMessage(
  db: PlatformDB,
  clerkUserId: string,
  id: string,
  now: Date = new Date(),
): Promise<boolean> {
  await db.ready;
  const row = await db.executor.updateTable('onboarding_guardian_messages')
    .set({ dismissed_at: now.toISOString() })
    .where('id', '=', id)
    .where('clerk_user_id', '=', clerkUserId)
    .where('dismissed_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Deletes state 30 days after its window ends, then messages whose state is
 * gone (messages are only created while state exists) and incidents older
 * than 30 days whose owner has no remaining state.
 */
export async function purgeExpiredGuardianRows(
  db: PlatformDB,
  now: Date,
): Promise<{ states: number; messages: number; incidents: number }> {
  await db.ready;
  const cutoff = new Date(now.getTime() - GUARDIAN_RETENTION_AFTER_WINDOW_MS).toISOString();
  return db.transaction(async (trx) => {
    const states = await trx.executor.deleteFrom('onboarding_guardian_state')
      .where('window_ends_at', '<=', cutoff).returning('clerk_user_id').execute();
    const messages = await trx.executor.deleteFrom('onboarding_guardian_messages')
      .where(({ not, exists, selectFrom }) => not(exists(selectFrom('onboarding_guardian_state')
        .select('onboarding_guardian_state.clerk_user_id')
        .whereRef('onboarding_guardian_state.clerk_user_id', '=', 'onboarding_guardian_messages.clerk_user_id'))))
      .returning('id').execute();
    const incidents = await trx.executor.deleteFrom('onboarding_guardian_incidents')
      .where('received_at', '<=', cutoff)
      .where(({ not, exists, selectFrom }) => not(exists(selectFrom('onboarding_guardian_state')
        .select('onboarding_guardian_state.clerk_user_id')
        .whereRef('onboarding_guardian_state.clerk_user_id', '=', 'onboarding_guardian_incidents.clerk_user_id'))))
      .returning('id').execute();
    return { states: states.length, messages: messages.length, incidents: incidents.length };
  });
}
