import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import {
  FLEET_ACTION_MIN_ROLE,
  FLEET_STEP_UP_ACTIONS,
  FleetActionSchema,
  fleetRoleAtLeast,
  type FleetAction,
  type FleetPrepareRequest,
} from '@matrix-os/contracts/fleet-admin';
import type { FleetActor } from './auth.js';
import { FleetAdminError } from './errors.js';
import { fleetActionHandler, type ExternalOutcome, type FleetActionDeps } from './action-handlers.js';
import {
  actorRefundTotalMinor,
  claimForExecution,
  findFleetActionByKey,
  FLEET_ACTION_LEASE_MS,
  finishAction,
  getFleetAction,
  hashParams,
  insertPreparedAction,
  leaseStaleExecution,
  renewActionLease,
  markPending,
  type FleetActionRecord,
} from './action-store.js';
import { createFleetRateLimiter, type FleetRateLimiter } from './rate-limit.js';

/**
 * Spec 2731 §5.2 and §10 (ENG-623): prepare, confirm, execute. Prepare stores
 * the server's own view of the action; execute acts only on that stored view,
 * for the same actor, once, under an idempotency key. Money and destructive
 * actions need a fresh Clerk reverification (decision Q3).
 */

export const FLEET_STEP_UP_MAX_AGE_MINUTES = 10;
/** Past this age Stripe idempotency keys may have expired; an unknown outcome is never retried. */
export const FLEET_RETRY_WINDOW_MS = 23 * 60 * 60_000;

const APP_BUILD_ACTIONS = new Set(['app.approve_build', 'app.revoke_build']);

export interface FleetExecuteResult {
  actionId: string;
  status: 'executing' | 'succeeded' | 'failed' | 'refused' | 'expired';
  resultCode: string | null;
}

function assertAllowed(actor: FleetActor, type: FleetAction['type']): void {
  if (!fleetRoleAtLeast(actor.role, FLEET_ACTION_MIN_ROLE[type])) throw new FleetAdminError('forbidden');
  if (type.startsWith('billing.') && !actor.features.money) throw new FleetAdminError('forbidden');
  // Build approval must come from the platform-served approval page with
  // evidence the server verified, never from inside the app whose build it
  // approves (spec 2731 §8.1). The `platform_page` context is only a
  // client-supplied header, so until that page and its server-side evidence
  // exist, build approval is unavailable here: builds are approved through
  // the operator bootstrap only.
  if (APP_BUILD_ACTIONS.has(type) || actor.appContext.kind === 'platform_page') throw new FleetAdminError('forbidden');
}

function stepUpFresh(actor: FleetActor): boolean {
  return actor.provenance === 'clerk-browser'
    && actor.factorAgeMinutes !== undefined
    && actor.factorAgeMinutes <= FLEET_STEP_UP_MAX_AGE_MINUTES;
}

function toResult(record: FleetActionRecord): FleetExecuteResult {
  const status = record.status === 'prepared' ? 'executing' : record.status;
  return { actionId: record.actionId, status, resultCode: record.resultCode };
}

function storedAction(record: FleetActionRecord): FleetAction {
  // The stored params are what the actor confirmed; refuse anything altered since.
  if (hashParams(record.params) !== record.paramsHash) throw new FleetAdminError('conflict');
  const parsed = FleetActionSchema.safeParse(record.params);
  if (!parsed.success) throw new FleetAdminError('conflict');
  return parsed.data;
}

export function createFleetActionService(deps: FleetActionDeps & {
  log?: (event: string, fields: Record<string, unknown>) => void;
  prepareLimiter?: FleetRateLimiter;
  /** How often an execution in flight renews its lease; a third of the lease by default. */
  leaseRenewMs?: number;
}) {
  const leaseRenewMs = deps.leaseRenewMs ?? Math.floor(FLEET_ACTION_LEASE_MS / 3);
  const log = deps.log ?? ((event, fields) => console.warn(JSON.stringify({ event, ...fields })));
  // 20 prepares per 10 minutes per actor.
  const prepareLimiter = deps.prepareLimiter ?? createFleetRateLimiter({ capacity: 20, refillPerMs: 20 / 600_000 });

  async function prepare(actor: FleetActor, request: FleetPrepareRequest) {
    assertAllowed(actor, request.action.type);
    if (!prepareLimiter.allow(actor.actorId)) throw new FleetAdminError('rate_limited');
    const plan = await fleetActionHandler(request.action.type).prepare(request.action, deps);
    const record = await insertPreparedAction(deps.db, {
      actorClerkUserId: actor.actorId,
      actorRole: actor.role,
      type: request.action.type,
      targetKind: plan.targetKind,
      targetId: plan.targetId,
      targetOwnerClerkUserId: plan.targetOwnerClerkUserId,
      appContext: actor.appContext,
      reasonCode: request.reasonCode,
      reason: request.reason,
      params: request.action as unknown as Record<string, unknown>,
      summary: { title: plan.title, lines: plan.lines, confirmText: plan.confirmText },
      amountMinor: plan.amountMinor,
      currency: plan.currency,
      now: deps.now(),
    });
    return {
      actionId: record.actionId,
      summary: { title: plan.title, lines: plan.lines },
      expiresAt: record.expiresAt.toISOString(),
      requiresStepUp: FLEET_STEP_UP_ACTIONS.has(request.action.type),
      confirmText: plan.confirmText,
    };
  }

  async function refuse(record: FleetActionRecord, code: string): Promise<void> {
    await deps.db.transaction(async (trx) => {
      const claimed = await claimForExecution(trx, {
        actionId: record.actionId, actorId: record.actorClerkUserId, idempotencyKey: record.idempotencyKey ?? randomUUID(), now: deps.now(),
      });
      if (claimed) await finishAction(trx, claimed, { status: 'refused', resultCode: code, now: deps.now() });
    });
  }

  async function execute(actor: FleetActor, actionId: string, body: { idempotencyKey: string; confirmText?: string | undefined }): Promise<FleetExecuteResult> {
    const replay = await findFleetActionByKey(deps.db, actor.actorId, body.idempotencyKey);
    if (replay) {
      if (replay.actionId !== actionId) throw new FleetAdminError('conflict');
      return toResult(replay);
    }
    const record = await getFleetAction(deps.db, actionId);
    if (!record || record.actorClerkUserId !== actor.actorId) throw new FleetAdminError('not_found');
    if (record.status !== 'prepared') throw new FleetAdminError('conflict');
    if (record.expiresAt.getTime() <= deps.now().getTime()) throw new FleetAdminError('expired');

    const action = storedAction(record);
    // Authorization is re-checked now: a role or membership lost since prepare refuses.
    try {
      assertAllowed(actor, action.type);
    } catch (err: unknown) {
      await refuse({ ...record, idempotencyKey: body.idempotencyKey }, 'forbidden');
      throw err;
    }
    if (record.summary.confirmText !== null && body.confirmText !== record.summary.confirmText) {
      throw new FleetAdminError('invalid_request');
    }
    // The action stays prepared, so the same request can be retried after reverification.
    if (FLEET_STEP_UP_ACTIONS.has(action.type) && !stepUpFresh(actor)) throw new FleetAdminError('step_up_required');

    const handler = fleetActionHandler(action.type);
    const plan = handler.execute(action, deps);
    const claimInput = { actionId, actorId: actor.actorId, idempotencyKey: body.idempotencyKey, now: deps.now() };

    if (plan.kind === 'db') {
      try {
        const done = await deps.db.transaction(async (trx) => {
          const claimed = await claimForExecution(trx, claimInput);
          if (!claimed) return null;
          const refusal = handler.guardClaim ? await handler.guardClaim(action, trx, claimed, deps) : null;
          if (refusal) {
            await finishAction(trx, claimed, { status: 'refused', resultCode: refusal, now: deps.now() });
            return { refusal };
          }
          const outcome = await plan.run(trx, claimed);
          await finishAction(trx, claimed, { status: 'succeeded', ...outcome, now: deps.now() });
          return { outcome };
        });
        if (!done) throw new FleetAdminError('conflict');
        if ('refusal' in done && done.refusal) throw new FleetAdminError(done.refusal, { cause: 'claim_guard' });
        return { actionId, status: 'succeeded', resultCode: done.outcome?.resultCode ?? null };
      } catch (err: unknown) {
        // The change rolled back with its claim; record the refusal on its own.
        const code = err instanceof FleetAdminError ? err.code : 'internal';
        if (!(err instanceof FleetAdminError && err.cause === 'claim_guard')
          && (await getFleetAction(deps.db, actionId))?.status === 'prepared') {
          await refuse({ ...record, idempotencyKey: body.idempotencyKey }, code);
        }
        throw err;
      }
    }

    const claimed = await deps.db.transaction(async (trx) => {
      const c = await claimForExecution(trx, claimInput);
      if (!c) return null;
      const refusal = handler.guardClaim ? await handler.guardClaim(action, trx, c, deps) : null;
      if (refusal) {
        await finishAction(trx, c, { status: 'refused', resultCode: refusal, now: deps.now() });
        return { refusal };
      }
      if (action.type === 'billing.refund') {
        // The daily cap is enforced inside the claim, serialized per actor.
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`fleet-refund:${actor.actorId}`}, 0))`.execute(trx.executor);
        const since = new Date(deps.now().getTime() - 24 * 60 * 60_000);
        const total = await actorRefundTotalMinor(trx, actor.actorId, since, c.actionId);
        if (total + (c.amountMinor ?? 0) > deps.refundDailyMaxMinor) {
          await finishAction(trx, c, { status: 'refused', resultCode: 'limit', now: deps.now() });
          return { refusal: 'limit' as const };
        }
      }
      return c;
    });
    if (claimed === null) throw new FleetAdminError('conflict');
    if ('refusal' in claimed) throw new FleetAdminError(claimed.refusal);

    try {
      const outcome = await whileLeased(claimed, () => plan.run(claimed));
      return await settleExternal(claimed, outcome);
    } catch (err: unknown) {
      if (err instanceof FleetAdminError) {
        await deps.db.transaction((trx) => finishAction(trx, claimed, { status: 'failed', resultCode: err.code, now: deps.now() }));
        throw err;
      }
      // A provider that refused outright (4xx other than 409 and 429, e.g. a
      // charge already fully refunded) gave a final answer: end the action so
      // it neither lingers nor holds the refund cap. Anything else may have
      // landed and stays for the reconciler.
      if (isDefiniteRefusal(err)) {
        await deps.db.transaction((trx) => finishAction(trx, claimed, { status: 'failed', resultCode: 'provider_refused', now: deps.now() }));
        throw new FleetAdminError('conflict', { cause: err });
      }
      log('fleet_action_external_failed', { actionId, type: action.type, error: err instanceof Error ? err.name : 'unknown' });
      // An outcome that can be read back stays executing for the reconciler;
      // anything else is failed as unknown for a person to check.
      if (!fleetActionHandler(action.type).recover) {
        await deps.db.transaction((trx) => finishAction(trx, claimed, { status: 'failed', resultCode: 'outcome_unknown', now: deps.now() }));
        throw new FleetAdminError('unavailable', { cause: err });
      }
      return { actionId, status: 'executing', resultCode: null };
    }
  }

  /**
   * Records an external outcome: success and provider-reported failure end the
   * action; a pending answer keeps it executing with its external reference so
   * the reconciler reads it again, and it keeps counting against limits.
   */
  async function settleExternal(record: FleetActionRecord, outcome: ExternalOutcome): Promise<FleetExecuteResult> {
    const { outcome: kind = 'succeeded', ...fields } = outcome;
    if (kind === 'pending') {
      await markPending(deps.db, record, fields.externalRef ?? null, fields.resultCode ?? 'pending', deps.now());
      return { actionId: record.actionId, status: 'executing', resultCode: fields.resultCode ?? null };
    }
    const status = kind === 'failed' ? 'failed' : 'succeeded';
    const landed = await deps.db.transaction((trx) => finishAction(trx, record, { status, ...fields, now: deps.now() }));
    if (landed) return { actionId: record.actionId, status, resultCode: fields.resultCode ?? null };
    // Another worker ended the action first; answer with what the audit says.
    log('fleet_action_settle_superseded', { actionId: record.actionId, type: record.type, outcome: status });
    const stored = await getFleetAction(deps.db, record.actionId);
    if (!stored || stored.status === 'executing' || stored.status === 'prepared') throw new FleetAdminError('conflict');
    return toResult(stored);
  }

  /**
   * Keeps an execution's lease alive while its external work runs, so a slow
   * provider operation (a resize waits up to 90 s for each of shutdown, resize
   * and start) is never taken over by the reconciler mid-flight. Renewal stops
   * when the work settles or another worker took the lease.
   */
  async function whileLeased<T>(record: FleetActionRecord, work: () => Promise<T>): Promise<T> {
    let stopped = false;
    const timer = setInterval(() => {
      if (stopped) return;
      renewActionLease(deps.db, record, deps.now()).then((held) => {
        if (!held) {
          stopped = true;
          clearInterval(timer);
          log('fleet_action_lease_lost', { actionId: record.actionId, type: record.type });
        }
      }, (err: unknown) => {
        log('fleet_action_lease_renew_failed', { actionId: record.actionId, error: err instanceof Error ? err.name : 'unknown' });
      });
    }, leaseRenewMs);
    timer.unref?.();
    try {
      return await work();
    } finally {
      stopped = true;
      clearInterval(timer);
    }
  }

  /**
   * Finishes one interrupted external action: reads its outcome back by the
   * durable action marker; retries with the same idempotency key only while
   * the key is surely still valid; otherwise records an unknown outcome.
   */
  async function reconcileOne(): Promise<boolean> {
    const now = deps.now();
    const record = await leaseStaleExecution(deps.db, now);
    if (!record) return false;
    let action: FleetAction;
    try {
      action = storedAction(record);
    } catch (err: unknown) {
      // The stored params no longer match what was confirmed: the owner's
      // account was deleted and the action redacted, or the row was altered.
      // Nothing can be read back or retried safely without them, so end the
      // action as unknown for a person to check. That also releases the
      // refund cap, instead of the lease failing on every pass forever.
      log('fleet_action_unrecoverable', { actionId: record.actionId, type: record.type, error: err instanceof Error ? err.name : 'unknown' });
      await deps.db.transaction((trx) => finishAction(trx, record, { status: 'failed', resultCode: 'outcome_unknown', now: deps.now() }));
      return true;
    }
    try {
      const handler = fleetActionHandler(action.type);
      const withinRetryWindow = now.getTime() - record.createdAt.getTime() < FLEET_RETRY_WINDOW_MS;
      // A recover that repeats the call is a retry: past the deadline it is not
      // made again, and the action ends as unknown below.
      const mayRecover = handler.recover && (!handler.recoverRepeatsCall || withinRetryWindow);
      let recovered: ExternalOutcome | null = null;
      try {
        recovered = mayRecover ? await handler.recover!(action, record, deps) : null;
      } catch (err: unknown) {
        // Only a recover that repeats the write can get a final refusal of it
        // (for example Clerk 404 for a deleted user). A recover that reads the
        // outcome back (a refund) proves nothing when the read is rejected: the
        // refund may have landed, so the action stays open, still counting
        // against the allowance, and a later pass reads again.
        if (handler.recoverRepeatsCall && isDefiniteRefusal(err)) {
          await deps.db.transaction((trx) => finishAction(trx, record, { status: 'failed', resultCode: 'provider_refused', now: deps.now() }));
          return true;
        }
        throw err;
      }
      if (recovered) {
        // A superseded decision is not replayed; its own outcome stays unconfirmed.
        await settleExternal(record, recovered.resultCode === 'superseded' ? { ...recovered, outcome: 'failed' } : recovered);
        return true;
      }
      const plan = handler.execute(action, deps);
      if (handler.recover && !handler.recoverRepeatsCall && plan.kind === 'external' && withinRetryWindow) {
        let outcome: ExternalOutcome;
        try {
          outcome = await whileLeased(record, () => plan.run(record));
        } catch (err: unknown) {
          // A definite refusal on the retry (for example the charge is already
          // fully refunded) is a final answer: end the action now instead of
          // holding it, and the refund cap, until the retry window closes.
          if (isDefiniteRefusal(err) || (err instanceof FleetAdminError && err.code !== 'unavailable')) {
            await deps.db.transaction((trx) => finishAction(trx, record, { status: 'failed', resultCode: 'provider_refused', now: deps.now() }));
            return true;
          }
          throw err;
        }
        await settleExternal(record, outcome);
        return true;
      }
      await deps.db.transaction((trx) => finishAction(trx, record, { status: 'failed', resultCode: 'outcome_unknown', now: deps.now() }));
      log('fleet_action_outcome_unknown', { actionId: record.actionId, type: record.type });
      return true;
    } catch (err: unknown) {
      // The lease lapses and a later pass tries again.
      log('fleet_action_reconcile_failed', { actionId: record.actionId, error: err instanceof Error ? err.name : 'unknown' });
      return true;
    }
  }

  return { prepare, execute, reconcileOne };
}

export type FleetActionService = ReturnType<typeof createFleetActionService>;

/** A definite provider refusal: an HTTP 4xx answer other than 409 (idempotency in flight) and 429 (rate limit). */
export function isDefiniteRefusal(err: unknown): boolean {
  const status = (err as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 409 && status !== 429;
}
