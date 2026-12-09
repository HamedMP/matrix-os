import {
  WorkComputerAllocationSchema, WorkComputerPriceSchema, type WorkComputerAssignment,
  type WorkComputerPrice, type WorkComputerProvisioner,
} from "@matrix-os/contracts/work-computers";
import type { CustomerVpsService } from "./customer-vps-types.js";

/** Funding resolves the authorized billing account, host handle and exact slot/plan before each dispatch.
 * Job funding must include a provider-enforced shutdown deadline and a reservation for its cap. */
export function createAssignedComputerProvisioner(options: {
  personal: Pick<CustomerVpsService, "provision">;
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
      if (JSON.stringify(terms) !== JSON.stringify(WorkComputerPriceSchema.parse(approved))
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
