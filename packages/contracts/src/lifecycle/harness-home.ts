import { z } from "zod/v4";

export const STUDIO_HARNESS_HOME_PATH = "/api/studio/harness-home";
const Revision = z.number().int().min(0).max(2_147_483_647);

export const HarnessHomeSchema = z.strictObject({
  revision: Revision,
  supported: z.boolean(),
  useMyHomeFolder: z.boolean(),
});
export type HarnessHome = z.infer<typeof HarnessHomeSchema>;

export const UpdateHarnessHomeSchema = z.strictObject({
  baseRevision: Revision,
  useMyHomeFolder: z.boolean(),
});
export type UpdateHarnessHome = z.infer<typeof UpdateHarnessHomeSchema>;
