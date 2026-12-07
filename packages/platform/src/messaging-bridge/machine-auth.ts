import { getRunningUserMachineByHandle, type PlatformDB } from "../db.js";
import { buildPlatformSyncVerificationToken, timingSafeTokenEquals } from "../platform-token.js";

export type MessagingBridgeMachineCredential = { handle: string; machineId: string; runtimeSlot: string; token: string };

/**
 * Bridge routes accept only the running primary customer machine's sync runtime token
 * (`MATRIX_SYNC_RUNTIME_TOKEN`), bound to machine id, runtime slot and rotation epoch. Never
 * the handle-only bearer: handles are reused after account deletion. Returns the owner's Clerk id.
 */
export function createMessagingBridgeMachineAuthenticator(db: PlatformDB, platformSecret: string) {
  return async ({ handle, machineId, runtimeSlot, token }: MessagingBridgeMachineCredential): Promise<string | null> => {
    if (!platformSecret || runtimeSlot !== "primary") return null;
    const machine = await getRunningUserMachineByHandle(db, handle, runtimeSlot);
    if (!machine || machine.machineId !== machineId || machine.provisioningClass !== "customer" || machine.accessClerkUserIds.length > 0) return null;
    const expected = buildPlatformSyncVerificationToken({ handle, machineId, runtimeSlot }, platformSecret, machine.runtimeTokenEpoch);
    return timingSafeTokenEquals(token, expected) ? machine.clerkUserId : null;
  };
}
