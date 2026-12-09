import { z } from "zod/v4";
import { WorkComputerAllocationSchema, WorkComputerPriceSchema, WorkComputerStatusSchema, type DesktopMove, type WorkComputerProvisioner, type WorkComputerRequestSchema } from "@matrix-os/contracts/work-computers";
import { requireSecureCollaborationPlatformBaseUrl } from "../collaboration/platform-base-url.js";
import { developmentWorkComputerProvider } from "./provider.js";

export function workComputerServices(env: NodeJS.ProcessEnv): {
  provider: WorkComputerProvisioner | null; move?: (input: DesktopMove) => Promise<void>;
} {
  const development = developmentWorkComputerProvider(env);
  const local = { provider: development };
  if (!env.PLATFORM_INTERNAL_URL || !env.UPGRADE_TOKEN || !env.MATRIX_HANDLE || env.MATRIX_PREVIEW_RUNTIME === "true") return local;
  const { UPGRADE_TOKEN: token, MATRIX_HANDLE: handle, PLATFORM_INTERNAL_URL: url } = env;
  async function send(input: z.infer<typeof WorkComputerRequestSchema>) {
    const response = await fetch(new URL("/internal/assigned-computers", requireSecureCollaborationPlatformBaseUrl(url)), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-matrix-handle": handle },
      body: JSON.stringify(input),
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error("Assigned computer unavailable"); }
    return response.json();
  }
  return {
    provider: development ?? (env.MATRIX_WORK_COMPUTER_PROVIDER === "hosted" ? {
      status: async (target, machineId) => WorkComputerStatusSchema.parse(await send({ action: "status", target, machineId })),
      price: async (target, payer) => WorkComputerPriceSchema.parse(await send({ action: "price", target, payer })),
      allocate: async (target, approved) => WorkComputerAllocationSchema.parse(await send({
        action: "allocate", target, terms: WorkComputerPriceSchema.parse(stripQuote(approved)), approved: true,
      })),
    } : null),
    async move(input) {
      z.strictObject({ moved: z.literal(true) }).parse(await send({ action: "move", input }));
    },
  };
}

/** A stored quote also carries the gateway's quote id and expiry. */
function stripQuote(approved: z.infer<typeof WorkComputerPriceSchema>) {
  return Object.fromEntries(Object.keys(WorkComputerPriceSchema.shape).map(key => [key, approved[key as keyof typeof approved]]));
}
