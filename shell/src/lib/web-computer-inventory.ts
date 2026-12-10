import { z } from "zod/v4";
import { MatrixComputerListSchema, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";

const ComputerContextSchema = z.object({ runtime: z.object({ runtimeSlot: MatrixComputerRuntimeSlotSchema }).passthrough() }).passthrough();

/** The owner's computers and the runtime slot this gateway serves. Pass a signal with a deadline. */
export async function loadWebComputers(gateway: string, signal: AbortSignal) {
  async function read(url: string): Promise<unknown> {
    const response = await fetch(url, { signal: signal, headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error("Computer inventory unavailable");
    return response.json();
  }
  const [list, context] = await Promise.all([read("/api/auth/computers?include=owned"), read(`${gateway}/api/system/info`)]);
  const inventory = MatrixComputerListSchema.parse(list);
  const slot = ComputerContextSchema.parse(context).runtime.runtimeSlot;
  // Installed runtime identity wins over the account's stored primary selection.
  // A bounded list may omit this verified installed slot; keep its valid choices.
  return { inventory, slot };
}

/**
 * Opens another computer. A full document load on purpose: it discards the previous owner/runtime connection,
 * sockets and state, which client-side navigation would keep.
 */
export function openWebComputer(gatewayPath: string): void {
  window.location.assign(gatewayPath);
}
