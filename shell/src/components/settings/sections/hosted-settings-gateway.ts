import { MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";

const SystemInfo = z.object({
  runtime: z.object({ handle: MatrixComputerHandleSchema, runtimeSlot: MatrixComputerRuntimeSlotSchema,
    machineId: z.string().min(1).max(160).nullish() }),
});

/** Match cookie-routed Chat first, then address that exact computer when sending the managed session bearer. */
export async function resolveHostedSettingsComputer(gatewayUrl: string, signal: AbortSignal, ownerBearer?: string) {
  const url = new URL(gatewayUrl);
  if (url.origin !== window.location.origin) throw new Error("Settings gateway unavailable");
  const response = await fetch(gatewayUrl + "/api/system/info", {
    ...(ownerBearer === undefined
      ? { credentials: "same-origin" as const }
      : { credentials: "omit" as const, headers: { Authorization: "Bearer " + ownerBearer } }),
    cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw new Error("Settings computer unavailable");
  const { handle, runtimeSlot, machineId } = SystemInfo.parse(await response.json()).runtime;
  const explicit = url.pathname.match(/^\/vm\/([^/]+)(?:\/~runtime\/([^/]+))?\/?$/);
  // A reply for another computer invalidates the mounted binding.
  if (explicit && (explicit[1] !== handle || (explicit[2] && explicit[2] !== runtimeSlot))) return null;
  return { gatewayUrl: url.origin + "/vm/" + handle + "/~runtime/" + runtimeSlot, runtimeSlot, machineId: machineId ?? null };
}
