import { z } from "zod/v4";

export const SAFE_SLUG = /^[a-z0-9][a-z0-9_-]{0,79}$/;

export const MatrixComputerHandleSchema = z.string()
  .min(2)
  .max(63)
  .regex(/^[a-z0-9][a-z0-9-]{1,62}$/, "Invalid Matrix computer handle");

/** Canonical Matrix runtime slot, including private Preview handles. */
export const MatrixComputerRuntimeSlotSchema = z.string().min(1).max(32)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, "Invalid Matrix computer runtime slot");

/** An unlinked installation's identity is delivered on the private bootstrap descriptor. */
export const LocalComputerRuntimeSlotSchema = z.literal("local");
const LocalOwnerUuidSchema = z.uuidv4();
export const LocalComputerOwnerIdSchema = z.string().length(42).refine(
  value => value.startsWith("local-") && LocalOwnerUuidSchema.safeParse(value.slice(6)).success,
  "Invalid local computer owner",
);
export const LocalComputerBootstrapIdentitySchema = z.strictObject({
  ownerId: LocalComputerOwnerIdSchema,
  runtimeSlot: LocalComputerRuntimeSlotSchema,
});

export const ProviderModelReferenceSchema = z.string()
  .min(1)
  .max(160)
  .regex(
    /^(?:(?:[A-Za-z0-9][A-Za-z0-9_.-]*:)?@cf\/)?[A-Za-z0-9][A-Za-z0-9_.:-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.:-]*)*(?:\[1m\])?$/,
    "Invalid model reference",
  )
  .refine((value) => !value.includes("[") ||
    /^(?:claude-(?:opus|sonnet|haiku|fable)-[A-Za-z0-9-]+|opus|sonnet|haiku|fable|best)\[1m\]$/.test(value), {
    message: "Extended context qualifier is only supported for Claude models",
  })
  .refine((value) => !value.includes(".."), {
    message: "Model reference cannot contain traversal",
  })
  .refine((value) => !/^[A-Za-z]:\//.test(value), {
    message: "Model reference cannot be an absolute path",
  });

const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

export const IsoTimestampSchema = z.string().regex(
  ISO_DATETIME,
  "Invalid ISO timestamp",
);
