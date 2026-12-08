import { MatrixComputerHandleSchema, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";

const SystemInfo = z.object({
  runtime: z.object({ handle: MatrixComputerHandleSchema, runtimeSlot: MatrixComputerRuntimeSlotSchema }),
});

/** Match cookie-routed Chat first, then address that exact computer when sending the managed session bearer. */
export function createHostedSettingsGateway(gatewayUrl: string) {
  let target: Promise<string> | undefined;
  async function resolve() {
    const url = new URL(gatewayUrl);
    if (url.origin !== window.location.origin) throw new Error("Settings gateway unavailable");
    const response = await fetch(gatewayUrl + "/api/system/info", {
      credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("Settings computer unavailable");
    const { handle, runtimeSlot } = SystemInfo.parse(await response.json()).runtime;
    return url.origin + "/vm/" + handle + "/~runtime/" + runtimeSlot;
  }
  return () => {
    target ??= resolve().catch((error: unknown) => { target = undefined; throw error; });
    return target;
  };
}
