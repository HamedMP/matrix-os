import { z } from "zod/v4";

/** A preference identifies a durable inventory entry. Its use still requires a current authorized binding. */
const computerDefaults = {
  defaultComputer: z.union([z.literal("primary"), z.uuid()]),
  keepAgentsRunning: z.boolean(),
};
const Revision = z.number().int().min(0).max(2_147_483_647);
export const ComputerDefaultsSchema = z.strictObject({ ...computerDefaults, revision: Revision });
export const UpdateComputerDefaultsSchema = z.strictObject({ ...computerDefaults, baseRevision: Revision });
export type ComputerDefaults = z.infer<typeof ComputerDefaultsSchema>;
export type UpdateComputerDefaults = z.infer<typeof UpdateComputerDefaultsSchema>;
export const INITIAL_COMPUTER_DEFAULTS: Readonly<ComputerDefaults> = {
  defaultComputer: "primary", keepAgentsRunning: true, revision: 0,
};
