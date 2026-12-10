import type { Context } from 'hono';
import { z } from 'zod/v4';
import { StoreError } from '@matrix-os/contracts/store';
import { getRunningUserMachineByHandle, type PlatformDB } from '../db.js';
import { buildPlatformSyncVerificationToken, timingSafeTokenEquals } from '../platform-token.js';

const HandleSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
const SlotSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/).default('primary');

export interface StoreMachine {
  ownerId: string;
  machineId: string;
  handle: string;
  runtimeSlot: string;
  runtimeTokenEpoch: number;
}

/**
 * Machine-bound auth for `/internal/containers/:handle/store/*` (spec 2786 auth matrix): the
 * already-provisioned sync credential bound to machine, slot and token epoch. The owner is the
 * machine's Clerk user, never a body field. A missing secret is `unavailable`, never 404.
 */
export async function authenticateStoreMachine(c: Context, db: PlatformDB | null, platformSecret: string | undefined): Promise<StoreMachine> {
  if (!db || !platformSecret || platformSecret.length < 32) throw new StoreError('unavailable');
  const handle = HandleSchema.safeParse(c.req.param('handle'));
  const slot = SlotSchema.safeParse(c.req.query('runtimeSlot') ?? undefined);
  if (!handle.success || !slot.success) throw new StoreError('invalid_request');
  const machine = await getRunningUserMachineByHandle(db, handle.data, slot.data);
  const header = c.req.header('authorization');
  const bearer = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
  if (!machine || (machine.provisioningClass !== 'customer' && machine.provisioningClass !== 'owned')
    || !timingSafeTokenEquals(bearer, buildPlatformSyncVerificationToken({ handle: machine.handle, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot }, platformSecret, machine.runtimeTokenEpoch))) {
    throw new StoreError('forbidden');
  }
  return {
    ownerId: machine.clerkUserId, machineId: machine.machineId, handle: machine.handle,
    runtimeSlot: machine.runtimeSlot, runtimeTokenEpoch: machine.runtimeTokenEpoch,
  };
}

/** Keep slot admission current through a Store write or protected read. */
export async function lockCurrentStoreMachine(trx: PlatformDB, machine: StoreMachine): Promise<void> {
  const active = await trx.executor.selectFrom('user_machines').select('machine_id')
    .where('machine_id', '=', machine.machineId).where('handle', '=', machine.handle)
    .where('runtime_slot', '=', machine.runtimeSlot).where('clerk_user_id', '=', machine.ownerId)
    .where('runtime_token_epoch', '=', machine.runtimeTokenEpoch)
    .where('provisioning_class', 'in', ['customer', 'owned'])
    .where('status', '=', 'running').where('activation_state', '=', 'authorized').where('deleted_at', 'is', null)
    .forShare().executeTakeFirst();
  if (!active) throw new StoreError('not_found');
}
