import { MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";

const SystemInfo = z.object({
  runtime: z.object({ handle: MatrixComputerHandleSchema, runtimeSlot: MatrixComputerRuntimeSlotSchema,
    machineId: z.string().min(1).max(160).nullish() }),
});

/** Match cookie-routed Chat first, then address that exact computer when sending the managed session bearer. */
export async function resolveHostedSettingsComputer(gatewayUrl: string, signal: AbortSignal) {
  const url = new URL(gatewayUrl);
  if (url.origin !== window.location.origin) throw new Error("Settings gateway unavailable");
  const response = await fetch(gatewayUrl + "/api/system/info", {
    credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw new Error("Settings computer unavailable");
  const { handle, runtimeSlot, machineId } = SystemInfo.parse(await response.json()).runtime;
  const requestedSlot = url.pathname.match(/\/~runtime\/([^/]+)$/)?.[1];
  if (requestedSlot && requestedSlot !== runtimeSlot) throw new Error("Settings computer unavailable");
  return { gatewayUrl: url.origin + "/vm/" + handle + "/~runtime/" + runtimeSlot, runtimeSlot, machineId: machineId ?? null };
}
