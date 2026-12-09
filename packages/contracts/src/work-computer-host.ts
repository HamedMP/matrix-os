// Server-only primitives shared by the gateway and the platform.
import { createHash, createHmac } from "node:crypto";
import {
  WorkComputerAllocationSchema, WorkComputerPriceSchema, type WorkComputerAssignment,
  type WorkComputerPrice, type WorkComputerProvisioner,
} from "./work-computers.js";

export function workComputerTarget(kind: WorkComputerAssignment["kind"], ownerId: string, id: string, organizationId?: string): WorkComputerAssignment {
  const digest = createHash("sha256").update(JSON.stringify([kind, ownerId, organizationId, id])).digest("hex");
  return { kind, id, ownerId, ...(organizationId ? { organizationId } : {}), runtimeSlot: `${kind}-${digest.slice(0, 23)}` };
}

export function desktopMoveSignature(key: string, body: string): string {
  return createHmac("sha256", key).update("matrix-assigned-desktop-move-v1\n").update(body).digest("hex");
}

/** Funding resolves the authorized billing account, host handle and exact slot/plan before each dispatch.
 * Job funding must include a provider-enforced shutdown deadline and a reservation for its cap. */
export function createAssignedComputerProvisioner(options: {
  personal: {
    provision(input: { clerkUserId: string; handle: string; runtimeSlot: string; serverType: string; location: WorkComputerPrice["region"] },
      options: { dispatch: "detached" }): Promise<{ machineId: string; status: "running" | "provisioning"; substrate?: "hetzner" | "metal"; waiting?: "capacity" }>;
  };
  funding(target: WorkComputerAssignment, payer: WorkComputerPrice["payer"]): Promise<{
    clerkUserId: string; handle: string; terms: WorkComputerPrice;
  }>;
}): WorkComputerProvisioner {
  return {
    async price(target, payer) {
      return WorkComputerPriceSchema.parse((await options.funding(target, payer)).terms);
    },
    async allocate(target, approved) {
      const current = await options.funding(target, approved.payer);
      const terms = WorkComputerPriceSchema.parse(current.terms);
      if (terms.payerId !== (approved.payer === "owner" ? target.ownerId : target.organizationId) || current.clerkUserId !== target.ownerId
        || Object.keys(terms).some(key => terms[key as keyof WorkComputerPrice] !== approved[key as keyof WorkComputerPrice])
        || terms.estimateMinor > terms.capMinor || (target.kind === "job" && !terms.durationSeconds)) {
        throw new Error("Quote changed");
      }
      const result = await options.personal.provision({
        clerkUserId: current.clerkUserId, handle: current.handle, runtimeSlot: target.runtimeSlot,
        serverType: terms.size, location: terms.region,
      }, { dispatch: "detached" });
      if (result.waiting || result.substrate === "metal") throw new Error("Assigned computer unavailable");
      return WorkComputerAllocationSchema.parse({ machineId: result.machineId, runtimeSlot: target.runtimeSlot,
        computerId: `computer:${target.runtimeSlot}`, status: result.status, provider: terms.provider });
    },
  };
}
