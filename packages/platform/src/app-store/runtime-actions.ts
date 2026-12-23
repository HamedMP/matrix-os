import { MATRIX_APP_STORE_RUNTIME_SLOT, MATRIX_HOSTED_BILLING_REGIONS } from '@matrix-os/contracts';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import type { RuntimeCatalog } from '../billing.js';
import type { BillingRuntimeAction, BillingRuntimeActionRecord } from '../billing-runtime-action-store.js';
import { getActiveUserMachineByClerkId, type PlatformDB, type UserMachineRecord } from '../db.js';
import { logEvent } from '../structured-log.js';
import { appStoreMachineSize, appStorePlansForSale } from './plans-for-sale.js';
import type { SupportPages } from './support-pages.js';

/**
 * The computer follows the App Store plan (spec 2796), as it follows a Stripe
 * one: when the plan stops granting access (expiry, the end of grace, billing
 * retry, a refund) the computer is suspended, so its channels and cron stop
 * too, and when access comes back it is resumed. Queued in the caller's
 * transaction with the entitlement it follows, linked to the App Store
 * subscription; the billing runtime dispatcher runs it. Its size does not
 * follow yet: no resize follows an App Store-to-App Store upgrade, so a
 * change to a plan whose computer is larger than the running one pages
 * support instead.
 */
export async function syncAppStoreComputer(trx: PlatformDB, input: {
  clerkUserId: string;
  originalTransactionId: string;
  grantsAccess: boolean;
  /** Set only by the write that moved the owner's App Store plan, so each change pages once. */
  planChange?: AppStorePlanChange;
  now: Date;
}): Promise<void> {
  await withAccountDeletionOwnerLock(trx, input.clerkUserId, async (locked, admission) => {
    if (!admission.newWorkAllowed) return;
    const machine = await getActiveUserMachineByClerkId(locked, input.clerkUserId, MATRIX_APP_STORE_RUNTIME_SLOT);
    if (!machine) return;
    if (input.planChange) pageSupportIfOutgrown(machine, input.clerkUserId, input.originalTransactionId, input.planChange);
    const stopped = machine.status === 'suspended' || machine.status === 'suspending';
    const at = input.now.toISOString();
    if (input.grantsAccess) {
      const suspends = await cancelOutstanding(locked, machine.machineId, 'suspend', at);
      if (stopped || suspends.running > 0) {
        await queue(locked, machine.machineId, input.originalTransactionId, 'resume', 'billing_recovered', at);
      }
      return;
    }
    const resumes = await cancelOutstanding(locked, machine.machineId, 'resume', at);
    if (!stopped || resumes.running > 0) {
      await queue(locked, machine.machineId, input.originalTransactionId, 'suspend', 'app_store_lapsed', at);
    }
  });
}

export interface AppStorePlanChange {
  fromPlanSlug: string;
  toPlanSlug: string;
  runtimeCatalog: RuntimeCatalog;
  /** The page is logged once the caller's transaction commits. */
  pages: SupportPages;
}

/**
 * Pages support when the new plan's computer, as the catalog sells it in this
 * computer's region, is larger than the computer as it runs in any of CPU,
 * memory or disk: the rule 7.2 offers plans by. A move back up to the size
 * the computer already has needs nothing. When either size is unknown,
 * support checks too.
 */
function pageSupportIfOutgrown(
  machine: UserMachineRecord, clerkUserId: string, originalTransactionId: string, change: AppStorePlanChange,
): void {
  const regionSlug = MATRIX_HOSTED_BILLING_REGIONS.find((region) => region.location === machine.location)?.slug;
  const running = appStoreMachineSize(change.runtimeCatalog, machine.serverType);
  const wanted = appStorePlansForSale(change.runtimeCatalog).find((plan) => plan.planSlug === change.toPlanSlug)?.machines
    .find((size) => size.regionSlug === regionSlug);
  if (running && wanted && wanted.vcpus <= running.vcpus && wanted.memoryGb <= running.memoryGb && wanted.diskGb <= running.diskGb) return;
  change.pages.push(() => logEvent('ERROR', 'app_store.upgrade_not_resized', {
    clerkUserId, machineId: machine.machineId, originalTransactionId,
    fromPlan: change.fromPlanSlug, toPlan: change.toPlanSlug, alert: 'support',
  }));
}

/** Cancels the machine's queued actions of one kind; a running one is asked to stop. */
async function cancelOutstanding(trx: PlatformDB, machineId: string, action: BillingRuntimeAction, at: string) {
  const rows = await sql<{ previous_status: 'queued' | 'running' }>`
    WITH targets AS MATERIALIZED (
      SELECT id, status AS previous_status FROM billing_runtime_actions
      WHERE machine_id = ${machineId} AND action = ${action} AND status IN ('queued', 'running')
      FOR UPDATE
    )
    UPDATE billing_runtime_actions AS pending SET
      status = CASE WHEN targets.previous_status = 'queued' THEN 'canceled' ELSE pending.status END,
      cancel_requested_at = CASE WHEN targets.previous_status = 'running' THEN ${at} ELSE pending.cancel_requested_at END,
      completed_at = CASE WHEN targets.previous_status = 'queued' THEN ${at} ELSE pending.completed_at END,
      updated_at = ${at}
    FROM targets WHERE pending.id = targets.id
    RETURNING targets.previous_status
  `.execute(trx.executor);
  return { running: rows.rows.filter((row) => row.previous_status === 'running').length };
}

async function queue(
  trx: PlatformDB, machineId: string, originalTransactionId: string,
  action: BillingRuntimeAction, reason: BillingRuntimeActionRecord['reason'], at: string,
): Promise<void> {
  await sql`
    INSERT INTO billing_runtime_actions (
      id, machine_id, app_store_original_transaction_id, action, reason, status, execute_after, attempts, created_at, updated_at
    ) VALUES (${randomUUID()}, ${machineId}, ${originalTransactionId}, ${action}, ${reason}, 'queued', ${at}, 0, ${at}, ${at})
    ON CONFLICT (machine_id, action) WHERE status IN ('queued', 'running') DO UPDATE SET
      stripe_subscription_id = NULL,
      app_store_original_transaction_id = EXCLUDED.app_store_original_transaction_id,
      reason = EXCLUDED.reason,
      cancel_requested_at = NULL,
      updated_at = EXCLUDED.updated_at
  `.execute(trx.executor);
}
