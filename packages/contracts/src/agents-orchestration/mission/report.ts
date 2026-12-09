import { z } from "zod/v4";
import { NodeIdSchema } from "#agents-orchestration/spawn";
import { MissionId } from "#agents-orchestration/mission/goals";

const line = z.string().trim().min(1).max(400);
export const MissionReportSchema = z.strictObject({
  goal: MissionId, nodeId: NodeIdSchema, state: z.enum(["blocked", "done"]), result: z.string().trim().min(1).max(16_384),
  layer: line.optional(), sha: z.string().regex(/^[a-f0-9]{7,64}$/).optional(), branch: line.optional(),
  pr: z.string().max(512).optional(), tests: line.optional(), review: line.optional(), blockers: z.array(line).max(8).optional(), next: line.optional(),
  clientRequestId: z.string().uuid(),
});
export type MissionReport = z.infer<typeof MissionReportSchema>;
export const MissionReportReceiptSchema = z.strictObject({
  seq: z.number().int().positive(), path: z.string().min(1).max(400), state: z.enum(["blocked", "done"]),
});
