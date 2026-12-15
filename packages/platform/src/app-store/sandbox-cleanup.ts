import { SubstrateKindSchema } from '@matrix-os/contracts';
import { getRuntimeAccessDecision } from '../billing.js';
import { resolveEffectiveBillingEntitlementForSlot } from '../billing-entitlement-resolver.js';
import type { CustomerVpsService } from '../customer-vps-types.js';
import type { PlatformDB } from '../db.js';
import { errorNameOf, logEvent } from '../structured-log.js';
import type { AppStoreConfig } from './config.js';

/** A sandbox computer is removed this long after its test subscription ended (spec 2796). */
export const SANDBOX_COMPUTER_RETENTION_MS = 24 * 60 * 60 * 1000;
/** At most this many removals a run; the next hourly run takes the rest. */
const REMOVALS_PER_RUN = 25;

export interface SandboxCleanupContext {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  config: Pick<AppStoreConfig, 'sandboxAllowlist'>;
  /** The normal delete path: soft delete, then the provider server (queued for retry when that fails). */
  customerVps: Pick<CustomerVpsService, 'delete'>;
}

/**
 * Removes the computers sandbox purchases built once their test subscription
 * has ended (spec 2796), so App Review and team test accounts do not keep
 * real servers billing. App Review buys in sandbox and must see a computer
 * build, so sandbox builds are allowed and cleaned up here instead.
 *
 * Deleting a server is not undone, so a computer is removed only when every
 * one of these holds:
 * - it was tagged `Sandbox` when it was built (`app_store_machines`);
 * - its owner is on the sandbox allowlist, which holds test accounts only;
 * - the subscription that built it expired or was refunded, and we recorded
 *   that at least 24 h ago (`updated_at`; Apple only reports an expiry once
 *   it has passed, so this is never before the subscription ended);
 * - its owner has no entitlement, from any source, that lets this computer run.
 *
 * The removal goes through `CustomerVpsService.delete` and alerts support.
 * Runs in the hourly App Store `sweep` job.
 */
export async function removeEndedSandboxComputers(ctx: SandboxCleanupContext, now: Date): Promise<number> {
  const allowlist = [...ctx.config.sandboxAllowlist];
  if (allowlist.length === 0) return 0;
  await ctx.db.ready;
  const cutoff = new Date(now.getTime() - SANDBOX_COMPUTER_RETENTION_MS);
  const candidates = await ctx.db.executor.selectFrom('app_store_machines as tag')
    .innerJoin('user_machines as machine', (join) => join
      .onRef('machine.machine_id', '=', 'tag.machine_id')
      .onRef('machine.clerk_user_id', '=', 'tag.clerk_user_id'))
    .innerJoin('app_store_subscriptions as subscription', (join) => join
      .onRef('subscription.original_transaction_id', '=', 'tag.original_transaction_id')
      .onRef('subscription.clerk_user_id', '=', 'tag.clerk_user_id'))
    .select(['tag.machine_id', 'tag.clerk_user_id', 'machine.runtime_slot', 'machine.substrate'])
    .where('tag.environment', '=', 'Sandbox')
    .where('tag.clerk_user_id', 'in', allowlist)
    .where('machine.deleted_at', 'is', null)
    .where('subscription.status', 'in', ['expired', 'revoked'])
    .where('subscription.updated_at', '<=', cutoff)
    .orderBy('tag.created_at')
    .limit(REMOVALS_PER_RUN)
    .execute();

  let removed = 0;
  for (const candidate of candidates) {
    try {
      const entitlement = await resolveEffectiveBillingEntitlementForSlot(
        ctx.db, candidate.clerk_user_id, now, candidate.runtime_slot, ctx.env,
      );
      const substrate = SubstrateKindSchema.safeParse(candidate.substrate);
      if (getRuntimeAccessDecision(entitlement, now, substrate.success ? substrate.data : undefined).runtimeProxyAllowed) continue;
      await ctx.customerVps.delete(candidate.machine_id);
      removed += 1;
      logEvent('WARNING', 'app_store.sandbox_computer_removed', {
        machineId: candidate.machine_id, clerkUserId: candidate.clerk_user_id, alert: 'support',
      });
    } catch (err: unknown) {
      logEvent('ERROR', 'app_store.sandbox_computer_remove_failed', {
        machineId: candidate.machine_id, errorName: errorNameOf(err), alert: 'support',
      });
    }
  }
  return removed;
}
