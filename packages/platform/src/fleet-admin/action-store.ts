import { createHash, randomBytes } from 'node:crypto';
import type { PlatformDB } from '../db.js';
import type { FleetAdminActionStatus } from './types.js';

/**
 * Spec 2731 §6 (ENG-623): the action state machine. Every transition is a
 * compare-and-set on the current status, and its audit event is inserted in
 * the same transaction, so the log and the state never diverge.
 */

export const FLEET_ACTION_PREPARE_TTL_MS = 5 * 60_000;
export const FLEET_ACTION_LEASE_MS = 2 * 60_000;

export interface FleetActionRecord {
  actionId: string;
  actorClerkUserId: string;
  actorRole: string;
  idempotencyKey: string | null;
  type: string;
  targetKind: 'machine' | 'user' | 'grant' | 'app_build';
  targetId: string;
  targetOwnerClerkUserId: string | null;
  params: Record<string, unknown>;
  paramsHash: string;
  summary: { title: string; lines: string[]; confirmText: string | null };
  amountMinor: number | null;
  currency: string | null;
  status: FleetAdminActionStatus;
  resultCode: string | null;
  externalRef: string | null;
  expiresAt: Date;
  createdAt: Date;
  leaseUntil: Date | null;
  attempts: number;
}

export function newFleetActionId(): string {
  return `fa_${randomBytes(18).toString('base64url')}`;
}

/** Key-order independent: JSONB does not keep the key order params were written with. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function hashParams(params: unknown): string {
  return createHash('sha256').update(canonicalJson(params)).digest('hex');
}

function parseJson(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

type Row = Awaited<ReturnType<typeof selectRow>>;
async function selectRow(db: PlatformDB, actionId: string) {
  return db.executor.selectFrom('fleet_admin_actions').selectAll().where('action_id', '=', actionId).executeTakeFirst();
}

function mapRow(row: NonNullable<Row>): FleetActionRecord {
  const summary = parseJson(row.summary) as FleetActionRecord['summary'];
  return {
    actionId: row.action_id,
    actorClerkUserId: row.actor_clerk_user_id,
    actorRole: row.actor_role,
    idempotencyKey: row.idempotency_key,
    type: row.type,
    targetKind: row.target_kind,
    targetId: row.target_id,
    targetOwnerClerkUserId: row.target_owner_clerk_user_id,
    params: parseJson(row.params) as Record<string, unknown>,
    paramsHash: row.params_hash,
    summary: { title: summary?.title ?? '', lines: summary?.lines ?? [], confirmText: summary?.confirmText ?? null },
    amountMinor: row.amount_minor === null ? null : Number(row.amount_minor),
    currency: row.currency,
    status: row.status,
    resultCode: row.result_code,
    externalRef: row.external_ref,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    leaseUntil: row.lease_until,
    attempts: row.attempts,
  };
}

export async function getFleetAction(db: PlatformDB, actionId: string): Promise<FleetActionRecord | null> {
  const row = await selectRow(db, actionId);
  return row ? mapRow(row) : null;
}

export async function findFleetActionByKey(db: PlatformDB, actorId: string, idempotencyKey: string): Promise<FleetActionRecord | null> {
  const row = await db.executor.selectFrom('fleet_admin_actions').selectAll()
    .where('actor_clerk_user_id', '=', actorId).where('idempotency_key', '=', idempotencyKey).executeTakeFirst();
  return row ? mapRow(row) : null;
}

async function insertEvent(trx: PlatformDB, action: Pick<FleetActionRecord, 'actionId' | 'actorClerkUserId' | 'type' | 'targetId' | 'targetOwnerClerkUserId'>,
  status: FleetAdminActionStatus, at: Date, resultCode: string | null = null, externalRef: string | null = null,
  redactedAt: Date | string | null = null): Promise<void> {
  await trx.executor.insertInto('fleet_admin_action_events').values({
    action_id: action.actionId,
    actor_clerk_user_id: action.actorClerkUserId,
    type: action.type,
    target_id: action.targetId,
    target_owner_clerk_user_id: action.targetOwnerClerkUserId,
    status,
    result_code: resultCode,
    external_ref: externalRef,
    at,
    redacted_at: redactedAt,
  }).execute();
}

export interface NewFleetAction {
  actorClerkUserId: string;
  actorRole: string;
  type: string;
  targetKind: FleetActionRecord['targetKind'];
  targetId: string;
  targetOwnerClerkUserId: string | null;
  appContext: unknown;
  reasonCode: string;
  reason: string;
  params: Record<string, unknown>;
  summary: FleetActionRecord['summary'];
  amountMinor: number | null;
  currency: string | null;
  now: Date;
}

export async function insertPreparedAction(db: PlatformDB, input: NewFleetAction): Promise<FleetActionRecord> {
  const actionId = newFleetActionId();
  const expiresAt = new Date(input.now.getTime() + FLEET_ACTION_PREPARE_TTL_MS);
  await db.transaction(async (trx) => {
    await trx.executor.insertInto('fleet_admin_actions').values({
      action_id: actionId,
      actor_clerk_user_id: input.actorClerkUserId,
      actor_role: input.actorRole,
      idempotency_key: null,
      type: input.type,
      target_kind: input.targetKind,
      target_id: input.targetId,
      target_owner_clerk_user_id: input.targetOwnerClerkUserId,
      app_context: JSON.stringify(input.appContext),
      reason_code: input.reasonCode,
      reason: input.reason,
      params: JSON.stringify(input.params),
      params_hash: hashParams(input.params),
      summary: JSON.stringify(input.summary),
      amount_minor: input.amountMinor,
      currency: input.currency,
      status: 'prepared',
      result_code: null,
      external_ref: null,
      expires_at: expiresAt,
      lease_until: null,
      created_at: input.now,
      updated_at: input.now,
      completed_at: null,
      redacted_at: null,
    }).execute();
    await insertEvent(trx, { ...input, actionId }, 'prepared', input.now);
  });
  return (await getFleetAction(db, actionId))!;
}

/**
 * prepared → executing, bound to the idempotency key, inside the caller's
 * transaction. Returns null when the action is no longer prepared (a
 * concurrent execute won, or it expired).
 */
export async function claimForExecution(trx: PlatformDB, input: {
  actionId: string; actorId: string; idempotencyKey: string; now: Date;
}): Promise<FleetActionRecord | null> {
  const row = await trx.executor.updateTable('fleet_admin_actions')
    .set({
      status: 'executing',
      idempotency_key: input.idempotencyKey,
      lease_until: new Date(input.now.getTime() + FLEET_ACTION_LEASE_MS),
      attempts: (eb) => eb('attempts', '+', 1),
      updated_at: input.now,
    })
    .where('action_id', '=', input.actionId)
    .where('actor_clerk_user_id', '=', input.actorId)
    .where('status', '=', 'prepared')
    .where('expires_at', '>', input.now)
    .returningAll()
    .executeTakeFirst();
  if (!row) return null;
  const action = mapRow(row);
  await insertEvent(trx, action, 'executing', input.now);
  return action;
}

/** Moves a still-open action to a final state with its audit event. */
export async function finishAction(trx: PlatformDB, action: FleetActionRecord, outcome: {
  status: 'succeeded' | 'failed' | 'refused' | 'expired';
  resultCode?: string | null;
  externalRef?: string | null;
  now: Date;
  from?: FleetAdminActionStatus[];
}): Promise<boolean> {
  const from = outcome.from ?? ['executing'];
  const row = await trx.executor.updateTable('fleet_admin_actions')
    .set({
      status: outcome.status,
      result_code: outcome.resultCode ?? null,
      external_ref: outcome.externalRef ?? null,
      lease_until: null,
      updated_at: outcome.now,
      completed_at: outcome.now,
    })
    .where('action_id', '=', action.actionId)
    .where('status', 'in', from)
    .returningAll()
    .executeTakeFirst();
  if (!row) return false;
  // The event copies the row as it is now, not the caller's copy from before
  // the work: account deletion may have redacted the action meanwhile, and its
  // owner id must not come back through the final event (Nima, review).
  await insertEvent(trx, mapRow(row), outcome.status, outcome.now, outcome.resultCode ?? null, outcome.externalRef ?? null, row.redacted_at);
  return true;
}

/**
 * Extends the lease of an execution this worker still owns. `attempts` is
 * bumped by every claim and every reconciler lease, so a worker whose lease
 * was taken over cannot extend the new owner's. Returns false once it lost it.
 */
export async function renewActionLease(db: PlatformDB, action: FleetActionRecord, now: Date): Promise<boolean> {
  const row = await db.executor.updateTable('fleet_admin_actions')
    .set({ lease_until: new Date(now.getTime() + FLEET_ACTION_LEASE_MS), updated_at: now })
    .where('action_id', '=', action.actionId)
    .where('status', '=', 'executing')
    .where('attempts', '=', action.attempts)
    .returning('action_id')
    .executeTakeFirst();
  return row !== undefined;
}

/** Leases one interrupted execution for the reconciler; SKIP LOCKED keeps instances apart. */
export async function leaseStaleExecution(db: PlatformDB, now: Date): Promise<FleetActionRecord | null> {
  return db.transaction(async (trx) => {
    const row = await trx.executor.selectFrom('fleet_admin_actions').select('action_id')
      .where('status', '=', 'executing').where('lease_until', '<', now)
      .orderBy('lease_until').limit(1).forUpdate().skipLocked().executeTakeFirst();
    if (!row) return null;
    const updated = await trx.executor.updateTable('fleet_admin_actions')
      .set({ lease_until: new Date(now.getTime() + FLEET_ACTION_LEASE_MS), attempts: (eb) => eb('attempts', '+', 1), updated_at: now })
      .where('action_id', '=', row.action_id).returningAll().executeTakeFirstOrThrow();
    return mapRow(updated);
  });
}

/** Expires prepared actions nobody executed; their audit shows the expiry. */
export async function expirePreparedActions(db: PlatformDB, now: Date, limit = 500): Promise<number> {
  const rows = await db.executor.selectFrom('fleet_admin_actions').selectAll()
    .where('status', '=', 'prepared').where('expires_at', '<=', now).limit(limit).execute();
  let expired = 0;
  for (const row of rows) {
    const done = await db.transaction((trx) => finishAction(trx, mapRow(row), { status: 'expired', now, from: ['prepared'] }));
    if (done) expired += 1;
  }
  return expired;
}

/**
 * The actor's refund total for the daily cap: every refund still executing
 * (its outcome unresolved, so it stays reserved however old it is) plus every
 * refund confirmed in the last 24 h, by when it completed rather than when it
 * was prepared, so a refund recovered late still counts for a full day.
 */
export async function actorRefundTotalMinor(trx: PlatformDB, actorId: string, since: Date, excludeActionId: string): Promise<number> {
  const row = await trx.executor.selectFrom('fleet_admin_actions')
    .select((eb) => eb.fn.coalesce(eb.fn.sum<string>('amount_minor'), eb.val('0')).as('total'))
    .where('actor_clerk_user_id', '=', actorId)
    .where('type', '=', 'billing.refund')
    .where('action_id', '!=', excludeActionId)
    .where((eb) => eb.or([
      eb('status', '=', 'executing'),
      eb.and([eb('status', '=', 'succeeded'), eb('completed_at', '>=', since)]),
    ]))
    .executeTakeFirst();
  return Number(row?.total ?? 0);
}

/** How long a pending provider answer waits before the reconciler reads it again. */
export const FLEET_PENDING_RECHECK_MS = 10 * 60_000;

/** Keeps an action executing after a pending provider answer, recording its reference and the next check. */
export async function markPending(db: PlatformDB, action: FleetActionRecord, externalRef: string | null, resultCode: string, now: Date): Promise<void> {
  await db.executor.updateTable('fleet_admin_actions')
    .set({
      external_ref: externalRef ?? action.externalRef,
      result_code: resultCode,
      lease_until: new Date(now.getTime() + FLEET_PENDING_RECHECK_MS),
      updated_at: now,
    })
    .where('action_id', '=', action.actionId).where('status', '=', 'executing')
    .execute();
}
