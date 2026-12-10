import { z } from "zod/v4";
import { GoalChildSchema, MissionId, MissionTimestamp } from "#agents-orchestration/mission/goals";
import { MatrixComputerRuntimeSlotSchema } from "#contract-primitives";

/** D70. Each query addresses one target. The caller and its grant live in the transport. */
const list = z.literal("agents.goals.list");
const get = z.literal("agents.goals.get");
const goalIds = z.array(MissionId).min(1).max(100).refine(ids => new Set(ids).size === ids.length);
export const MissionGoalWorkersQuerySchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: list, runtimeSlot: MatrixComputerRuntimeSlotSchema, goalIds }),
  z.strictObject({ operation: get, runtimeSlot: MatrixComputerRuntimeSlotSchema, goalId: MissionId }),
]);
export type MissionGoalWorkersQuery = z.infer<typeof MissionGoalWorkersQuerySchema>;

const count = z.number().int().nonnegative();
const child = GoalChildSchema.pick({ nodeId: true, label: true, harness: true, state: true, placement: true })
  .extend({ lastProgressAt: MissionTimestamp });
export const MissionGoalWorkersReplySchema = z.union([
  z.strictObject({ status: z.literal("denied") }),
  z.strictObject({ status: z.literal("unavailable") }),
  z.strictObject({ status: z.literal("ok"), operation: list, counts: z.array(z.strictObject({ goalId: MissionId, count })).min(1).max(100) }),
  z.strictObject({ status: z.literal("ok"), operation: get, goalId: MissionId, count, children: z.array(child).max(50) }),
]);
export type MissionGoalWorkersReply = z.infer<typeof MissionGoalWorkersReplySchema>;
export type ReadMissionGoalWorkers = (query: MissionGoalWorkersQuery, signal: AbortSignal) => Promise<MissionGoalWorkersReply>;

/** Check a verified target's payload against the original selector before counting any rows. */
export function parseMissionGoalWorkersReply(query: MissionGoalWorkersQuery, payload: unknown): MissionGoalWorkersReply {
  const parsed = MissionGoalWorkersReplySchema.safeParse(payload);
  if (!parsed.success) return { status: "unavailable" };
  const reply = parsed.data;
  if (reply.status !== "ok") return reply;
  if (query.operation === "agents.goals.list" && reply.operation === query.operation) {
    const remaining = new Set(query.goalIds);
    for (const row of reply.counts) {
      if (!remaining.delete(row.goalId)) return { status: "unavailable" };
    }
    if (remaining.size === 0) return reply;
  }
  if (query.operation === "agents.goals.get" && reply.operation === query.operation && reply.goalId === query.goalId) {
    const distinctChildren = new Set(reply.children.map(row => row.nodeId));
    if (distinctChildren.size === reply.children.length && reply.children.length <= reply.count) return reply;
  }
  return { status: "unavailable" };
}
