import { createHash } from 'node:crypto';

/** Reserved durable operation namespace; client-controlled recipe references are not provenance. */
export const MANAGED_CUSTOM_OPERATION_PREFIX = 'req_managedcustom_';
export const MANAGED_CUSTOM_RECOVERY_PREFIX = `${MANAGED_CUSTOM_OPERATION_PREFIX}recover_`;
/** Only Hatch can safely replay this operation because its activation also commits the draft and profile. */
export const MANAGED_CUSTOM_HATCH_PREFIX = `${MANAGED_CUSTOM_RECOVERY_PREFIX}hatch_`;
export function managedCustomRecoveryRequestId(ownerId: string, botId: string, baseRevision: number): string {
  return MANAGED_CUSTOM_RECOVERY_PREFIX + createHash('sha256').update(JSON.stringify([ownerId, botId, baseRevision])).digest('hex');
}
export function isManagedCustomRecoveryRequestId(value: string): boolean {
  return value.startsWith(MANAGED_CUSTOM_RECOVERY_PREFIX);
}
export function managedCustomOperationRequestId(ownerId: string, clientRequestId: string): string {
  return MANAGED_CUSTOM_OPERATION_PREFIX + createHash('sha256').update(JSON.stringify([ownerId, clientRequestId])).digest('hex');
}
export function isManagedCustomOperationRequestId(value: string): boolean {
  return value.startsWith(MANAGED_CUSTOM_OPERATION_PREFIX);
}

export function managedCustomHatchRequestId(ownerId: string, draftId: string, clientRequestId: string): string {
  return MANAGED_CUSTOM_HATCH_PREFIX + createHash('sha256').update(JSON.stringify([ownerId, draftId, clientRequestId])).digest('hex');
}
