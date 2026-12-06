import {
  claimBillingRuntimeAction,
  finalizeBillingRuntimeAction,
  isBillingRuntimeActionRunnable,
  listDispatchableBillingRuntimeActions,
  listDispatchableBillingRuntimeActionsForMachine,
  retryBillingRuntimeAction,
  type PlatformDB,
} from './db.js';
import { BILLING_RUNTIME_ACTION_MAX_ATTEMPTS } from './billing-runtime-action-store.js';
import {
  compExpirySuspensionStillDue,
  compRepaidResumeStillDue,
  finishCompRuntimeAction,
} from './fleet-admin/comp-expiry.js';

const BILLING_RUNTIME_ACTION_LEASE_MS = 5 * 60 * 1000;
const BILLING_RUNTIME_ACTION_BATCH_SIZE = 20;
const BILLING_RUNTIME_ACTION_RETRY_DELAYS_MS = [
  60 * 1000,
  5 * 60 * 1000,
  30 * 60 * 1000,
  2 * 60 * 60 * 1000,
] as const;

export interface BillingRuntimeActionService {
  suspendForBilling(machineId: string, shouldContinue?: () => Promise<boolean>): Promise<void>;
  resumeForBilling(machineId: string, shouldContinue?: () => Promise<boolean>): Promise<void>;
}

export interface BillingRuntimeActionDispatchResult {
  checked: number;
  completed: number;
  retried: number;
  failed: number;
}

export async function dispatchBillingRuntimeActions(input: {
  db: PlatformDB;
  customerVpsService: BillingRuntimeActionService;
  now?: () => Date;
  batchSize?: number;
  captureEvent?: (
    event: 'matrix_vps_suspended' | 'matrix_vps_resumed',
    options: { properties: Record<string, string | number | boolean | undefined> },
  ) => void;
}): Promise<BillingRuntimeActionDispatchResult> {
  const now = input.now ?? (() => new Date());
  const currentTime = now();
  const batchSize = Math.max(
    1,
    Math.min(100, Math.trunc(input.batchSize ?? BILLING_RUNTIME_ACTION_BATCH_SIZE)),
  );
  const actions = await listDispatchableBillingRuntimeActions(
    input.db,
    currentTime.toISOString(),
    batchSize,
  );
  const queue = [...actions];
  const queuedActionIds = new Set(queue.map((action) => action.id));
  // Reserve one bounded compensation slot per initially claimed action so a
  // state reversal never waits for the next scheduled worker batch.
  const maxQueuedActions = batchSize * 2;
  let completed = 0;
  let retried = 0;
  let failed = 0;
  let checked = 0;

  const appendDueCompensation = async (machineId: string) => {
    if (queue.length >= maxQueuedActions) return;
    const candidates = await listDispatchableBillingRuntimeActionsForMachine(
      input.db,
      machineId,
      now().toISOString(),
      maxQueuedActions - queue.length,
    );
    for (const candidate of candidates) {
      if (queue.length >= maxQueuedActions) break;
      if (queuedActionIds.has(candidate.id)) continue;
      queuedActionIds.add(candidate.id);
      queue.push(candidate);
    }
  };

  for (const action of queue) {
    checked += 1;
    const claimedAt = now();
    const claimed = await claimBillingRuntimeAction(
      input.db,
      action.id,
      claimedAt.toISOString(),
      new Date(claimedAt.getTime() + BILLING_RUNTIME_ACTION_LEASE_MS).toISOString(),
      BILLING_RUNTIME_ACTION_MAX_ATTEMPTS,
    );
    if (!claimed) continue;
    // Spec 2731: a suspension queued because a fleet comp expired is wanted
    // only while the owner still has no paid access, and a resume queued
    // because they paid again only while they still have it. Both are
    // re-checked here and between steps. The decision to cancel is only
    // remembered here; finishing writes the cancellation, the final status
    // and any undo of a started change in one transaction.
    const compSuspend = claimed.action === 'suspend' && claimed.reason === 'comp_expired';
    const compResume = claimed.action === 'resume' && claimed.reason === 'comp_repaid';
    const compAction = compSuspend || compResume;
    let compCancelled = false;
    const stillDue = compAction
      ? async () => {
        if (compCancelled) return false;
        const due = compSuspend
          ? await compExpirySuspensionStillDue(input.db, claimed.machineId, now())
          : await compRepaidResumeStillDue(input.db, claimed.machineId, now());
        if (!due) compCancelled = true;
        return due;
      }
      : async () => true;
    const finish = () => (compAction
      ? finishCompRuntimeAction(input.db, claimed, now(), compCancelled)
      : finalizeBillingRuntimeAction(input.db, claimed.id, now().toISOString()));
    if (!(await isBillingRuntimeActionRunnable(input.db, claimed.id)) || !(await stillDue())) {
      let finalStatus: Awaited<ReturnType<typeof finish>>;
      try {
        finalStatus = await finish();
      } catch (err: unknown) {
        // Nothing was written; the lease lapses and a later pass decides again.
        console.error(
          `[billing-runtime] finishing ${claimed.action} failed actionId=${claimed.id}:`,
          err instanceof Error ? err.name : typeof err,
        );
        continue;
      }
      if (finalStatus === 'canceled') await appendDueCompensation(claimed.machineId);
      continue;
    }

    try {
      const shouldContinue = async () => (await isBillingRuntimeActionRunnable(input.db, claimed.id)) && (await stillDue());
      if (claimed.action === 'suspend') {
        await input.customerVpsService.suspendForBilling(claimed.machineId, shouldContinue);
      } else {
        await input.customerVpsService.resumeForBilling(claimed.machineId, shouldContinue);
      }
      const finalStatus = await finish();
      if (finalStatus === 'completed') {
        completed += 1;
        try {
          input.captureEvent?.(
            claimed.action === 'suspend'
              ? 'matrix_vps_suspended'
              : 'matrix_vps_resumed',
            { properties: { reason: claimed.reason, attempt: claimed.attempts } },
          );
        } catch (err: unknown) {
          console.warn(
            `[billing-runtime] telemetry capture failed action=${claimed.action}:`,
            err instanceof Error ? err.name : typeof err,
          );
        }
      } else if (finalStatus === 'canceled') {
        await appendDueCompensation(claimed.machineId);
      }
    } catch (err: unknown) {
      console.error(
        `[billing-runtime] ${claimed.action} failed actionId=${claimed.id} machineId=${claimed.machineId}:`,
        err instanceof Error ? err.name : typeof err,
      );
      const exhausted = claimed.attempts >= BILLING_RUNTIME_ACTION_MAX_ATTEMPTS;
      const retryDelay = BILLING_RUNTIME_ACTION_RETRY_DELAYS_MS[
        Math.min(claimed.attempts - 1, BILLING_RUNTIME_ACTION_RETRY_DELAYS_MS.length - 1)
      ] ?? BILLING_RUNTIME_ACTION_RETRY_DELAYS_MS.at(-1)!;
      const failedAt = now();
      const updated = await retryBillingRuntimeAction(input.db, {
        id: claimed.id,
        nowIso: failedAt.toISOString(),
        nextExecuteAfter: new Date(failedAt.getTime() + retryDelay).toISOString(),
        errorCode: 'runtime_action_failed',
        exhausted,
      });
      if (updated) {
        if (exhausted) failed += 1;
        else retried += 1;
      } else {
        // Cancelled while it failed; a comp action also undoes a started change, atomically.
        const finalStatus = await finish();
        if (finalStatus === 'canceled') await appendDueCompensation(claimed.machineId);
      }
    }
  }

  return { checked, completed, failed, retried };
}
