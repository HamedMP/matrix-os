/** Internal database slots. The staged guest boots with its final primary identity. */
export const FREE_UPGRADE_TARGET_SLOT = 'upgrade-target';
export const FREE_UPGRADE_SOURCE_SLOT = 'upgrade-source';
const PARKED_PAID_SLOT = 'free-restore-paid';
export const FREE_UPGRADE_PARKED_PAID_SLOT_PATTERN = `${PARKED_PAID_SLOT}-%`;

export function parkedPaidBackupSlot(machineId: string): string {
  return `${PARKED_PAID_SLOT}-${machineId}`;
}

export function isInternalRuntimeSlot(slot: string): boolean {
  return slot === FREE_UPGRADE_SOURCE_SLOT || slot === FREE_UPGRADE_TARGET_SLOT
    || slot === PARKED_PAID_SLOT || slot.startsWith(`${PARKED_PAID_SLOT}-`);
}
