import { OwnedMachineRuntimeSlotSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { SAFE_PRINCIPAL_USER_ID } from "../request-principal.js";

export interface DesktopPairingRuntime { ownerId: string; machineId: string }

/** Both pairing and Desktop Link serve the Gateway's own provisioned computer. */
export function readDesktopPairingRuntime(env: NodeJS.ProcessEnv): DesktopPairingRuntime | null {
  const slotAllowed = env.MATRIX_SUBSTRATE === "owned"
    ? OwnedMachineRuntimeSlotSchema.safeParse(env.MATRIX_RUNTIME_SLOT).success
    : env.MATRIX_RUNTIME_SLOT === "primary";
  if (!env.MATRIX_HANDLE || !slotAllowed || env.MATRIX_PREVIEW_RUNTIME === "true") return null;
  const ownerId = env.MATRIX_USER_ID ?? env.MATRIX_CLERK_USER_ID;
  const machineId = z.uuid().safeParse(env.MATRIX_MACHINE_ID);
  if (!ownerId || !SAFE_PRINCIPAL_USER_ID.test(ownerId) || !machineId.success) return null;
  return { ownerId, machineId: machineId.data.toLowerCase() };
}
