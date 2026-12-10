import { randomUUID } from 'node:crypto';
import { AccountDeletionAdmissionError, withAccountDeletionAdmission } from '../account-deletion/admission.js';
import { CustomerVpsError } from '../customer-vps-errors.js';
import { toUserMachineRow } from '../database/user-machine-records.js';
import type { DeveloperToolId } from '../developer-tools.js';
import { getActiveUserMachineByClerkId, lockUserMachineProvisioning, type PlatformDB } from '../db.js';
import { BUILDER_WAITING_FAILURE_CODE, isWaitingForBuilderCapacity } from './metal-build-contract.js';
import { errorCode } from './metal-build-helpers.js';
import { neverRegistered } from './metal-registration-window.js';
import type { MetalProvisioner } from './metal-provisioner.js';

/**
 * A paid Studio v2 Builder on Matrix bare metal (spec 2792 LC-3, Hamed
 * 2026-12-08). Builder never runs on Hetzner: when no metal host can hold its
 * 32 GiB, the plan is a waitlist everywhere.
 *
 * - Before payment, `availability` answers from a read-only placement, so the
 *   plan card and checkout refuse a Builder that cannot be built right now.
 * - After payment, `provision` builds the VM with the Builder shape. If the
 *   room went between checkout and build, the owner waits in line: their slot
 *   holds one `failed` row with failure code `metal_capacity_waiting` and no
 *   VM. The row is the queue entry, so the active-runtime unique index
 *   keeps it to one per owner and slot, and the metal provisioner's own claim
 *   replaces it with the real build exactly once.
 * - `retryWaiting` (the metal maintenance pass) builds the line oldest first
 *   as capacity frees, and drops an owner whose plan no longer buys a Builder.
 *
 * Waiting costs no build attempt: the row starts at attempt 0, so the first
 * real build is attempt 1.
 */

/** The catalog's server type for a plan that runs on Matrix bare metal (billing-catalog.ts). */
export const METAL_SERVER_TYPE = 'metal';
export { BUILDER_WAITING_FAILURE_CODE, isWaitingForBuilderCapacity } from './metal-build-contract.js';
/** How long one availability answer is reused; plan cards poll it. */
export const BUILDER_AVAILABILITY_TTL_MS = 15_000;
/** Waiting owners tried per maintenance pass. */
export const BUILDER_WAITING_RETRY_BATCH = 20;

export type BuilderAvailability = 'available' | 'waitlist';

export type PaidBuilderProvisionResult =
  /** A VM is being built, or the slot already holds this owner's metal runtime. */
  | { kind: 'machine'; machineId: string }
  /** No host has room: the owner is in line. `machineId` is the waiting row. */
  | { kind: 'waiting'; machineId: string }
  | { kind: 'refused'; error: 'unavailable' | 'throttled' | 'retry_exhausted' | 'support_required' };

export interface WaitingBuilder {
  machineId: string;
  clerkUserId: string;
  handle: string;
  runtimeSlot: string;
  developerTools: DeveloperToolId[];
  waitingSince: string;
}

/**
 * Builds one waiting owner's computer through the paid provisioning path, which
 * checks their entitlement again. `not_entitled`: the plan no longer buys a
 * metal Builder, so the owner leaves the line.
 */
export type WaitingBuilderBuild = (waiting: WaitingBuilder) => Promise<'built' | 'waiting' | 'not_entitled'>;

type Log = (event: string, fields: Record<string, unknown>) => void;
const defaultLog: Log = (event, fields) => console.error(`[metal-paid-builder] ${event}`, JSON.stringify(fields));

export interface PaidBuilderDeps {
  db: PlatformDB;
  metal: Pick<MetalProvisioner, 'provision' | 'peekCapacity'>;
  now?: () => Date;
  machineIdFactory?: () => string;
  availabilityTtlMs?: number;
  log?: Log;
}

export function createPaidBuilder(deps: PaidBuilderDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? defaultLog;
  const machineIdFactory = deps.machineIdFactory ?? randomUUID;
  const ttlMs = deps.availabilityTtlMs ?? BUILDER_AVAILABILITY_TTL_MS;
  // One shared answer: Builder availability is the same for every owner and region.
  let cached: { at: number; value: Promise<BuilderAvailability> } | undefined;

  async function readAvailability(): Promise<BuilderAvailability> {
    // Owners already in line are first: a new checkout never takes their place.
    const inLine = await db.executor.selectFrom('user_machines').select('machine_id')
      .where('status', '=', 'failed')
      .where('failure_code', '=', BUILDER_WAITING_FAILURE_CODE)
      .where('deleted_at', 'is', null)
      .limit(1)
      .executeTakeFirst();
    if (inLine) return 'waitlist';
    // Unreachable hosts count as no room: nobody pays for a Builder that cannot be built.
    return await deps.metal.peekCapacity('builder') === 'available' ? 'available' : 'waitlist';
  }

  type Marked = { kind: 'machine' | 'waiting'; machineId: string } | null;

  /** Puts the owner in line, or reports the runtime that took the slot meanwhile. */
  async function markWaiting(input: {
    clerkUserId: string; handle: string; runtimeSlot: string; developerTools?: readonly DeveloperToolId[];
  }): Promise<Marked> {
    const at = now().toISOString();
    try {
      return await withAccountDeletionAdmission(db, input.clerkUserId, async (trx): Promise<Marked> => {
        await lockUserMachineProvisioning(trx, input.clerkUserId);
        const current = await getActiveUserMachineByClerkId(trx, input.clerkUserId, input.runtimeSlot);
        if (current) {
          if (isWaitingForBuilderCapacity(current)) return { kind: 'waiting', machineId: current.machineId };
          if (current.substrate !== 'metal') return null;
          if (current.status !== 'failed') return { kind: 'machine', machineId: current.machineId };
          // A computer that ran keeps its row for support; only a first build waits in line.
          if (!neverRegistered(current)) return null;
          // A failed build whose retry found no room: it waits with the attempts it has used.
          const marked = await trx.executor.updateTable('user_machines')
            .set({ failure_code: BUILDER_WAITING_FAILURE_CODE, failure_at: at })
            .where('machine_id', '=', current.machineId)
            .where('status', '=', 'failed')
            .where('deleted_at', 'is', null)
            .returning('machine_id')
            .executeTakeFirst();
          return marked ? { kind: 'waiting', machineId: marked.machine_id } : null;
        }
        // DO NOTHING on the active owner-and-slot scope, then read the winner: a
        // concurrent request for this slot converges on one row.
        const inserted = await trx.executor.insertInto('user_machines')
          .values(toUserMachineRow({
            machineId: machineIdFactory(),
            clerkUserId: input.clerkUserId,
            handle: input.handle,
            runtimeSlot: input.runtimeSlot,
            // No host yet, so not a metal row (user_machines_metal_host_check); it never has a server either.
            provisioningClass: 'customer',
            status: 'failed',
            failureCode: BUILDER_WAITING_FAILURE_CODE,
            failureAt: at,
            attempt: 0,
            ...(input.developerTools ? { developerTools: [...input.developerTools] } : {}),
            provisionedAt: at,
            activationState: 'authorized',
          }))
          .onConflict((oc) => oc.doNothing())
          .returning('machine_id')
          .executeTakeFirst();
        if (inserted) return { kind: 'waiting', machineId: inserted.machine_id };
        const winner = await getActiveUserMachineByClerkId(trx, input.clerkUserId, input.runtimeSlot);
        if (winner && isWaitingForBuilderCapacity(winner)) return { kind: 'waiting', machineId: winner.machineId };
        return winner?.substrate === 'metal' && winner.status !== 'failed' ? { kind: 'machine', machineId: winner.machineId } : null;
      });
    } catch (error: unknown) {
      if (!(error instanceof AccountDeletionAdmissionError)) {
        log('waiting_mark_failed', { code: errorCode(error) });
      }
      return null;
    }
  }

  /** Takes an owner whose plan no longer buys a Builder out of the line. */
  async function leaveLine(machineId: string): Promise<boolean> {
    const at = now().toISOString();
    const left = await db.executor.updateTable('user_machines')
      .set({ status: 'deleted', deleted_at: at })
      .where('machine_id', '=', machineId)
      .where('status', '=', 'failed')
      .where('failure_code', '=', BUILDER_WAITING_FAILURE_CODE)
      .where('deleted_at', 'is', null)
      .returning('machine_id')
      .executeTakeFirst();
    return left !== undefined;
  }

  return {
    /** Whether a Builder bought now could be built now. Read-only and shared for a few seconds. */
    availability(): Promise<BuilderAvailability> {
      const at = now().getTime();
      if (cached && at >= cached.at && at - cached.at < ttlMs) return cached.value;
      const value = readAvailability();
      const entry = { at, value };
      cached = entry;
      // A failed read is not kept: the next caller reads again.
      value.catch((error: unknown) => {
        if (cached === entry) cached = undefined;
        log('availability_read_failed', { code: errorCode(error) });
      });
      return value;
    },

    /** Builds the owner's Builder VM, or puts them in line when no host has room. Never Hetzner. */
    async provision(input: {
      clerkUserId: string; handle: string; runtimeSlot: string; developerTools?: readonly DeveloperToolId[];
    }): Promise<PaidBuilderProvisionResult> {
      const result = await deps.metal.provision({
        clerkUserId: input.clerkUserId, handle: input.handle, runtimeSlot: input.runtimeSlot,
        tier: 'paid', shape: 'builder',
        ...(input.developerTools ? { developerTools: input.developerTools } : {}),
      });
      if (!('error' in result)) {
        cached = undefined;
        return { kind: 'machine', machineId: result.machineId };
      }
      if (result.error === 'busy') {
        cached = undefined;
        return await markWaiting(input) ?? { kind: 'refused', error: 'unavailable' };
      }
      if (result.error === 'throttled') {
        // A retry inside the rebuild window: an owner in line is still in line.
        const current = await getActiveUserMachineByClerkId(db, input.clerkUserId, input.runtimeSlot);
        if (current && isWaitingForBuilderCapacity(current)) return { kind: 'waiting', machineId: current.machineId };
      }
      return { kind: 'refused', error: result.error };
    },

    /**
     * One pass over the line, oldest first. Stops at the first owner who still
     * has no room, so nobody behind them is built ahead of them.
     */
    async retryWaiting(build: WaitingBuilderBuild): Promise<{ checked: number; built: number; left: number }> {
      await db.ready;
      const rows = await db.executor.selectFrom('user_machines')
        .select(['machine_id', 'clerk_user_id', 'handle', 'runtime_slot', 'developer_tools', 'provisioned_at'])
        .where('status', '=', 'failed')
        .where('failure_code', '=', BUILDER_WAITING_FAILURE_CODE)
        .where('deleted_at', 'is', null)
        .orderBy('provisioned_at')
        .orderBy('machine_id')
        .limit(BUILDER_WAITING_RETRY_BATCH)
        .execute();
      let checked = 0;
      let built = 0;
      let left = 0;
      for (const row of rows) {
        checked += 1;
        const waiting = await getActiveUserMachineByClerkId(db, row.clerk_user_id, row.runtime_slot);
        // The owner retried from the journey meanwhile, or left the line.
        if (!waiting || waiting.machineId !== row.machine_id || !isWaitingForBuilderCapacity(waiting)) continue;
        let outcome: Awaited<ReturnType<WaitingBuilderBuild>>;
        try {
          outcome = await build({
            machineId: waiting.machineId, clerkUserId: waiting.clerkUserId, handle: waiting.handle,
            runtimeSlot: waiting.runtimeSlot, developerTools: waiting.developerTools, waitingSince: waiting.provisionedAt,
          });
        } catch (error: unknown) {
          // This owner's build failed for another reason; the next pass tries them again.
          log('waiting_build_failed', { machineId: row.machine_id, code: errorCode(error) });
          continue;
        }
        if (outcome === 'waiting') break;
        if (outcome === 'built') built += 1;
        else if (await leaveLine(row.machine_id)) left += 1;
      }
      if (built > 0 || left > 0) cached = undefined;
      return { checked, built, left };
    },
  };
}

export type PaidBuilder = ReturnType<typeof createPaidBuilder>;

/**
 * The maintenance pass's build: the same paid provisioning request the journey
 * makes, so the owner's entitlement is checked again and their plan decides
 * where the computer runs. The service is passed
 * structurally: it depends on this module, not the other way round.
 */
export function builderRetryThroughService(service: {
  provision(input: {
    clerkUserId: string; handle: string; runtimeSlot: string; developerTools: DeveloperToolId[];
  }, options: { dispatch: 'detached' }): Promise<{ waiting?: 'capacity' }>;
}): WaitingBuilderBuild {
  return async (waiting) => {
    try {
      const response = await service.provision({
        clerkUserId: waiting.clerkUserId, handle: waiting.handle, runtimeSlot: waiting.runtimeSlot,
        developerTools: waiting.developerTools,
      }, { dispatch: 'detached' });
      return response.waiting ? 'waiting' : 'built';
    } catch (error: unknown) {
      if (error instanceof CustomerVpsError && error.code === 'billing_required') return 'not_entitled';
      throw error;
    }
  };
}
