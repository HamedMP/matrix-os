import { createHash } from "node:crypto";
import type { WorkComputerAssignment, WorkComputerPrice, WorkComputerProvisioner } from "@matrix-os/contracts/work-computers";

export function workComputerTarget(kind: WorkComputerAssignment["kind"], ownerId: string, id: string, organizationId?: string): WorkComputerAssignment {
  const digest = createHash("sha256").update(JSON.stringify([kind, ownerId, organizationId, id])).digest("hex");
  return { kind, id, ownerId, ...(organizationId ? { organizationId } : {}), runtimeSlot: `${kind}-${digest.slice(0, 23)}` };
}

/** A simulated provider has no cloud credentials or network transport. Its durable identity is the approved slot. */
export function developmentWorkComputerProvider(env: NodeJS.ProcessEnv): WorkComputerProvisioner | null {
  if (env.NODE_ENV !== "development" && env.NODE_ENV !== "test") return null;
  async function price(target: WorkComputerAssignment, payer: WorkComputerPrice["payer"]): Promise<WorkComputerPrice> {
    if (payer === "organization" && (!target.organizationId || target.organizationId !== env.MATRIX_DEV_WORK_COMPUTER_PAYER_ORG)) {
      throw new Error("Organization funding unavailable");
    }
    const job = target.kind === "job";
    return { payer, payerId: payer === "owner" ? target.ownerId : target.organizationId!, provider: "development",
      currency: "USD", size: "cpx22", region: "fsn1", period: job ? "job" : "month",
      estimateMinor: job ? 10 : 1200, capMinor: job ? 10 : 1200, durationSeconds: job ? 3600 : null };
  }
  return {
    price,
    async allocate(target, approved) {
      const current = await price(target, approved.payer);
      if (Object.entries(current).some(([key, value]) => approved[key as keyof WorkComputerPrice] !== value)) throw new Error("Quote changed");
      const hash = createHash("sha256").update(JSON.stringify([target.ownerId, target.runtimeSlot])).digest("hex");
      const machineId = [hash.slice(0,8), hash.slice(8,12), "5"+hash.slice(13,16), "a"+hash.slice(17,20), hash.slice(20,32)].join("-");
      return { machineId, runtimeSlot: target.runtimeSlot, computerId: `computer:${target.runtimeSlot}`, status: "running", provider: "development" };
    },
  };
}
