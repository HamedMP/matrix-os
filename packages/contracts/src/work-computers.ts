import { z } from "zod/v4";
import { MatrixComputerRuntimeSlotSchema } from "#contract-primitives";

export const WorkComputerPriceSchema = z.strictObject({
  provider: z.enum(["development", "hosted"]),
  payer: z.enum(["owner", "organization"]),
  payerId: z.string().min(1).max(256),
  size: z.string().min(1).max(40),
  region: z.enum(["fsn1", "nbg1", "hel1", "ash", "hil"]),
  currency: z.literal("USD"),
  period: z.enum(["month", "job"]),
  estimateMinor: z.number().int().nonnegative(),
  capMinor: z.number().int().nonnegative(),
  durationSeconds: z.number().int().positive().nullable(),
});
export type WorkComputerPrice = z.infer<typeof WorkComputerPriceSchema>;
export const WorkComputerQuoteSchema = WorkComputerPriceSchema.extend({
  quoteId: z.uuid(), expiresAt: z.iso.datetime(),
});
export const WorkComputerAllocationSchema = z.strictObject({
  machineId: z.uuid(), runtimeSlot: MatrixComputerRuntimeSlotSchema,
  computerId: z.string().regex(/^computer:[a-z0-9-]{1,32}$/),
  status: z.enum(["running", "provisioning"]),
  provider: WorkComputerPriceSchema.shape.provider,
});
export type WorkComputerAllocation = z.infer<typeof WorkComputerAllocationSchema>;
export interface WorkComputerAssignment {
  ownerId: string;
  organizationId?: string;
  kind: "employee" | "job";
  id: string;
  runtimeSlot: string;
}

/** Both callers persist the approved terms and reuse the same runtime slot on retries. */
export interface WorkComputerProvisioner {
  price(target: WorkComputerAssignment, payer: WorkComputerPrice["payer"]): Promise<WorkComputerPrice>;
  allocate(target: WorkComputerAssignment, approved: WorkComputerPrice): Promise<WorkComputerAllocation>;
}
