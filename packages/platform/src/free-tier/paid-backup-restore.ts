import { getActiveUserMachineByClerkId, type PlatformDB, type UserMachineRecord } from '../db.js';
import { FREE_UPGRADE_PARKED_PAID_SLOT_PATTERN, parkedPaidBackupSlot } from '../free-upgrades/slots.js';
import { FREE_RUNTIME_SLOT } from './free-entitlement.js';
import { paidRightsEnded, storedEntitlementEnded } from './former-paid-owner.js';

export function isPaidBackupSource(machine: UserMachineRecord | undefined): machine is UserMachineRecord {
  return Boolean(machine && machine.substrate === 'vps' && machine.provisioningClass === 'customer'
    && machine.status === 'suspended' && machine.activationState === 'authorized' && machine.runtimeSlot === FREE_RUNTIME_SLOT);
}

/** Read storage before taking the owner's billing lock, then recheck the machine and access under that lock. */
export async function inspectPaidBackupSource(
  db: PlatformDB, owner: string, at: string, hasBackup: ((owner: string) => Promise<boolean>) | undefined,
): Promise<UserMachineRecord | undefined> {
  if (!hasBackup) return undefined;
  const source = await getActiveUserMachineByClerkId(db, owner, FREE_RUNTIME_SLOT);
  if (!isPaidBackupSource(source) || !await storedEntitlementEnded(db, owner, at) || !await paidRightsEnded(db, owner, at)) return undefined;
  return await hasBackup(owner) ? source : undefined;
}

export async function hasParkedPaidBackupSource(db: PlatformDB, owner: string) {
  const row = await db.executor.selectFrom('user_machines').select('machine_id')
    .where('clerk_user_id', '=', owner).where('runtime_slot', 'like', FREE_UPGRADE_PARKED_PAID_SLOT_PATTERN)
    .where('substrate', '=', 'vps').where('activation_state', '=', 'awaiting_billing')
    .where('status', '=', 'suspended').where('deleted_at', 'is', null).executeTakeFirst();
  return Boolean(row);
}

/** Preserves the dormant paid disk through Free admission and initial restore. */
export async function parkPaidBackupSource(db: PlatformDB, source: UserMachineRecord): Promise<void> {
  await db.executor.updateTable('user_machines').set(eb => ({
    runtime_slot: parkedPaidBackupSlot(source.machineId), activation_state: 'awaiting_billing',
    runtime_token_epoch: eb('runtime_token_epoch', '+', 1),
  })).where('machine_id', '=', source.machineId).where('clerk_user_id', '=', source.clerkUserId)
    .where('generation', '=', source.generation).where('runtime_slot', '=', FREE_RUNTIME_SLOT)
    .where('status', '=', 'suspended').where('activation_state', '=', 'authorized').where('deleted_at', 'is', null)
    .returning('machine_id').executeTakeFirstOrThrow();
}
