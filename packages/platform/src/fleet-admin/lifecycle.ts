import { setTimeout as delay } from 'node:timers/promises';
import { sql } from 'kysely';
import { getUserMachine } from '../database/user-machines.js';
import type { PlatformDB } from '../db.js';
import type { CustomerVpsService } from '../customer-vps-types.js';
import type { SubstrateRegistry } from '../substrates/registry.js';
import { wakeOnDemandRuntime } from '../substrates/substrate-wake.js';
import type { OnDemandRuntimeSubstrate } from '../substrates/types.js';
import type { FleetLifecycle } from './action-handlers.js';
import { FleetAdminError } from './errors.js';
import { CustomerVpsError } from '../customer-vps-errors.js';

/**
 * Spec 2731 §5.2 (ENG-623): runtime lifecycle for staff actions, built only
 * from the platform's existing fenced paths: the shared on-demand wake, the
 * metal substrate's generation-fenced suspend, and the customer VPS service's
 * resize and delete. No state is written here without a compare-and-set on
 * the machine's status and generation.
 */

export const FLEET_SLEEP_CONFIRM_MS = 15_000;
export const FLEET_LIFECYCLE_TIMEOUT_MS = 30_000;

export function createFleetLifecycle(deps: {
  db: PlatformDB;
  substrates?: SubstrateRegistry;
  customerVps?: Pick<CustomerVpsService, 'resize' | 'delete'>;
  now?: () => Date;
  confirmPollMs?: number;
}): FleetLifecycle {
  const now = deps.now ?? (() => new Date());

  async function metal() {
    const lookup = deps.substrates?.get('metal');
    if (!lookup?.ok || !lookup.substrate.startsOnDemand) throw new FleetAdminError('unavailable');
    return lookup.substrate as OnDemandRuntimeSubstrate;
  }

  async function machine(machineId: string) {
    const row = await getUserMachine(deps.db, machineId);
    if (!row || row.deletedAt) throw new FleetAdminError('not_found');
    return row;
  }

  /**
   * The sleeper's rule, read now rather than at prepare: only the primary slot
   * of an owner on the free plan with no active override may sleep.
   */
  async function sleepsOnFreePlan(machineId: string): Promise<boolean> {
    const at = now().toISOString();
    const rows = await sql<{ free: boolean }>`
      SELECT (m.runtime_slot = 'primary'
        AND EXISTS (SELECT 1 FROM billing_entitlements e WHERE e.clerk_user_id = m.clerk_user_id AND e.source = 'free')
        AND NOT EXISTS (SELECT 1 FROM billing_entitlement_overrides o WHERE o.clerk_user_id = m.clerk_user_id
          AND o.revoked_at IS NULL AND (o.expires_at IS NULL OR o.expires_at > ${at}))) AS free
      FROM user_machines m WHERE m.machine_id = ${machineId} AND m.deleted_at IS NULL
    `.execute(deps.db.executor);
    return rows.rows[0]?.free === true;
  }

  return {
    async wake(machineId) {
      const m = await machine(machineId);
      if (m.substrate !== 'metal') throw new FleetAdminError('conflict');
      const { result } = await wakeOnDemandRuntime(deps.db, await metal(), m, {
        now, signal: AbortSignal.timeout(FLEET_LIFECYCLE_TIMEOUT_MS),
      });
      if (result.state === 'running' || result.state === 'starting') return result.state;
      if (result.state === 'busy') throw new FleetAdminError('conflict');
      throw new FleetAdminError('unavailable');
    },

    async sleep(machineId) {
      const m = await machine(machineId);
      if (m.substrate !== 'metal' || m.status !== 'running') throw new FleetAdminError('conflict');
      // Paid runtimes never sleep, and the plan may have changed since prepare.
      if (!(await sleepsOnFreePlan(machineId))) throw new FleetAdminError('conflict');
      const substrate = await metal();
      const ref = { machineId: m.machineId, handle: m.handle, runtimeSlot: m.runtimeSlot, generation: m.generation };
      const signal = AbortSignal.timeout(FLEET_LIFECYCLE_TIMEOUT_MS);
      const stopped = await substrate.stop(ref, signal);
      if (stopped.state === 'failed') throw new FleetAdminError('unavailable');
      const deadline = Date.now() + FLEET_SLEEP_CONFIRM_MS;
      while (Date.now() < deadline) {
        if (await substrate.isSuspended(ref, signal)) {
          // The owner became paid while hostd was suspending: resume at once,
          // as the sleeper does, instead of recording a paid runtime asleep.
          if (!(await sleepsOnFreePlan(machineId))) {
            await substrate.ensureRunning(ref, AbortSignal.timeout(FLEET_LIFECYCLE_TIMEOUT_MS));
            throw new FleetAdminError('conflict');
          }
          // Same compare-and-set as the sleeper: only the generation we suspended, only from running.
          await deps.db.executor.updateTable('user_machines')
            .set({ status: 'suspended', awake_since: null, wake_failures: 0 })
            .where('machine_id', '=', m.machineId).where('generation', '=', m.generation)
            .where('status', '=', 'running').where('deleted_at', 'is', null)
            .execute();
          return 'suspended';
        }
        await delay(deps.confirmPollMs ?? 1_000, undefined, { signal });
      }
      // hostd is still snapshotting; the ingress records the sleep on the next request.
      return 'suspend_requested';
    },

    async resize(machineId, serverType) {
      if (!deps.customerVps) throw new FleetAdminError('unavailable');
      const service = deps.customerVps;
      await mapVpsErrors(() => service.resize({ machineId, serverType } as Parameters<CustomerVpsService['resize']>[0]));
    },

    async destroy(machineId) {
      if (!deps.customerVps) throw new FleetAdminError('unavailable');
      const service = deps.customerVps;
      await mapVpsErrors(() => service.delete(machineId));
    },
  };
}

/** The VPS service's typed refusals become stable fleet codes; anything else stays an unknown outcome. */
async function mapVpsErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err: unknown) {
    if (err instanceof CustomerVpsError) {
      if (err.status === 404) throw new FleetAdminError('not_found', { cause: err });
      if (err.status === 400 || err.status === 409 || err.status === 422) throw new FleetAdminError('conflict', { cause: err });
    }
    throw err;
  }
}
