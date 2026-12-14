import { z } from "zod/v4";

export const MATRIX_NODE_SETUP_CHANNEL = "matrix-node:setup-local";
export const MATRIX_NODE_SETUP_REQUEST = z.strictObject({});
export const MATRIX_NODE_SETUP_RESPONSE = z.union([
  z.strictObject({ status: z.literal("linked"), nodeId: z.uuid() }),
  z.strictObject({ status: z.enum(["sign-in-required", "unpaired", "unavailable", "different-pairing"]) }),
]);
export type SetupMatrixNodeResult = z.infer<typeof MATRIX_NODE_SETUP_RESPONSE>;
