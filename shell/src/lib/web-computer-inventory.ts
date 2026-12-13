import { MatrixComputerListSchema, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";

const ComputerContextSchema = z.object({ runtime: z.object({ runtimeSlot: MatrixComputerRuntimeSlotSchema }) });

async function readJson(url: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    headers: { Accept: "application/json" },
    redirect: "error",
  });
  if (!response.ok) throw new Error("Computer inventory unavailable");
  return response.json();
}

export async function readWebComputerInventory(signal: AbortSignal) {
  const list = await readJson("/api/auth/computers?include=owned", signal);
  return MatrixComputerListSchema.parse(list);
}

/** The viewer's inventory and the runtime that actually serves the current Desktop document. */
export async function loadWebComputers(gateway: string, signal: AbortSignal) {
  const [inventory, context] = await Promise.all([
    readWebComputerInventory(signal), readJson(`${gateway}/api/system/info`, signal),
  ]);
  return { inventory, slot: ComputerContextSchema.parse(context).runtime.runtimeSlot };
}
