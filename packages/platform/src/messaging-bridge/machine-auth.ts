import { getRunningUserMachineByHandle, type PlatformDB } from "../db.js";
import { buildPlatformSyncVerificationToken, timingSafeTokenEquals } from "../platform-token.js";

export interface MessagingBridgeMachineCredential {
  handle: string;
  machineId: string;
  runtimeSlot: string;
  token: string;
}

/**
 * The gateway's credential for bridge routes: the runtime's sync token
 * (`MATRIX_SYNC_RUNTIME_TOKEN`), which is bound to the machine id, runtime slot
 * and rotation epoch. The handle-only bearer is never accepted: handles are
 * reused after account deletion, so it would let a former owner's machine act
 * for the handle's next owner. Only the handle's running primary customer
 * machine qualifies; Preview, Private Preview, owned and shared machines do not.
 * Returns the owner's Clerk id, or null.
 */
export function createMessagingBridgeMachineAuthenticator(db: PlatformDB, platformSecret: string) {
  return async (credential: MessagingBridgeMachineCredential): Promise<string | null> => {
    if (!platformSecret || credential.runtimeSlot !== "primary") return null;
    const machine = await getRunningUserMachineByHandle(db, credential.handle, "primary");
    if (!machine || machine.machineId !== credential.machineId) return null;
    if (machine.provisioningClass !== "customer" || machine.accessClerkUserIds.length > 0) return null;
    const expected = buildPlatformSyncVerificationToken(
      { handle: machine.handle, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot },
      platformSecret,
      machine.runtimeTokenEpoch,
    );
    return timingSafeTokenEquals(credential.token, expected) ? machine.clerkUserId : null;
  };
}
