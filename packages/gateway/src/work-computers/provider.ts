import { createHash } from "node:crypto";
import { createAssignedComputerProvisioner } from "@matrix-os/contracts/work-computer-host";
import type { WorkComputerAssignment, WorkComputerPrice, WorkComputerProvisioner } from "@matrix-os/contracts/work-computers";

export { workComputerTarget } from "@matrix-os/contracts/work-computer-host";

/** A simulated provider has no cloud credentials or network transport. Its durable identity is the approved slot. */
export function developmentWorkComputerProvider(env: NodeJS.ProcessEnv): WorkComputerProvisioner | null {
  if (env.NODE_ENV !== "development" && env.NODE_ENV !== "test" && env.MATRIX_WORK_COMPUTER_PROVIDER !== "development") return null;
  async function price(target: WorkComputerAssignment, payer: WorkComputerPrice["payer"]): Promise<WorkComputerPrice> {
    if (payer === "organization" && (!target.organizationId || target.organizationId !== env.MATRIX_DEV_WORK_COMPUTER_PAYER_ORG)) {
      throw new Error("Organization funding unavailable");
    }
    const job = target.kind === "job";
    return { payer, payerId: payer === "owner" ? target.ownerId : target.organizationId!, provider: "development",
      currency: "USD", size: "cpx22", region: "fsn1", period: job ? "job" : "month",
      estimateMinor: job ? 10 : 1200, capMinor: job ? 10 : 1200, durationSeconds: job ? 3600 : null };
  }
  return createAssignedComputerProvisioner({
    funding: async (target, payer) => ({ clerkUserId: target.ownerId, handle: "development", terms: await price(target, payer) }),
    personal: {
      async provision({ clerkUserId, runtimeSlot }) {
        const hash = createHash("sha256").update(JSON.stringify([clerkUserId, runtimeSlot])).digest("hex");
        const machineId = [hash.slice(0, 8), hash.slice(8, 12), "5" + hash.slice(13, 16), "a" + hash.slice(17, 20), hash.slice(20, 32)].join("-");
        return { machineId, status: "running" };
      },
    },
  });
}
