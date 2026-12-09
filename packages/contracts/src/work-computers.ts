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
export const WorkComputerAssignmentSchema = z.strictObject({
  ownerId: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/),
  organizationId: z.string().regex(/^org_[A-Za-z0-9_-]{1,124}$/).optional(),
  kind: z.enum(["employee", "job"]), id: z.string().min(1).max(128), runtimeSlot: MatrixComputerRuntimeSlotSchema,
});
export type WorkComputerAssignment = z.infer<typeof WorkComputerAssignmentSchema>;

export const DesktopMoveSchema = z.strictObject({
  ownerId: WorkComputerAssignmentSchema.shape.ownerId, machineId: z.uuid(), runtimeSlot: MatrixComputerRuntimeSlotSchema,
  organizationId: WorkComputerAssignmentSchema.shape.organizationId.unwrap(), mutationId: z.uuid(),
  revision: z.number().int().positive(), icon: z.string().min(1).max(2048),
  x: z.number().int().min(0).max(16384), y: z.number().int().min(0).max(16384), expiresAt: z.iso.datetime(),
});
export type DesktopMove = z.infer<typeof DesktopMoveSchema>;
export const WorkComputerStatusSchema = z.enum(["provisioning", "running", "unavailable"]);
export type WorkComputerStatus = z.infer<typeof WorkComputerStatusSchema>;
export const WorkComputerRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status"), target: WorkComputerAssignmentSchema, machineId: z.uuid() }),
  z.strictObject({ action: z.literal("price"), target: WorkComputerAssignmentSchema, payer: WorkComputerPriceSchema.shape.payer }),
  z.strictObject({ action: z.literal("allocate"), target: WorkComputerAssignmentSchema, terms: WorkComputerPriceSchema, approved: z.literal(true) }),
  z.strictObject({ action: z.literal("move"), input: DesktopMoveSchema }),
]);
/** Both callers persist the approved terms and reuse the same runtime slot on retries. */
export interface WorkComputerProvisioner {
  status?(target: WorkComputerAssignment, machineId: string): Promise<WorkComputerStatus>;
  price(target: WorkComputerAssignment, payer: WorkComputerPrice["payer"]): Promise<WorkComputerPrice>;
  allocate(target: WorkComputerAssignment, approved: WorkComputerPrice): Promise<WorkComputerAllocation>;
}
