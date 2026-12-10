// Server-only wire format shared by the platform and the receiving gateway.
import { createHash } from "node:crypto";
import { z } from "zod/v4";
import { MatrixComputerRuntimeSlotSchema } from "#contract-primitives";
import { MissionGoalWorkersQuerySchema, type MissionGoalWorkersQuery } from "@matrix-os/contracts/mission-goal-workers";

export const MISSION_WORKER_AUDIENCE = "matrix-mission-worker-target";
export const MISSION_WORKER_ISSUER = "matrix-os-platform";
export const MISSION_WORKER_SOURCE_HEADER = "x-matrix-mission-worker-source";
export const MISSION_WORKER_BROKER_PATH = "/internal/mission/goal-workers";
export const MISSION_WORKER_HEADER = "x-matrix-mission-worker-grant";
export const MISSION_WORKER_TARGET_PATH = "/api/internal/mission/goal-workers";
export const MISSION_WORKER_TTL_SECONDS = 20;
const id = z.string().min(1).max(256);
export const MissionWorkerBrokerRequest = z.strictObject({
  ownerId: id, sourceSlot: MatrixComputerRuntimeSlotSchema, tokenId: id.nullable(), query: MissionGoalWorkersQuerySchema,
});
const timestamp = z.number().int().nonnegative();
export const MissionWorkerGrantClaims = z.strictObject({
  iss: z.literal(MISSION_WORKER_ISSUER), aud: z.literal(MISSION_WORKER_AUDIENCE),
  iat: timestamp, exp: timestamp, sub: id,
  caller: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("owner") }),
    z.strictObject({ kind: z.literal("token"), tokenId: id }),
  ]),
  scope: z.literal("agents.read"),
  operation: z.enum(["agents.goals.list", "agents.goals.get"]),
  sourceSlot: MatrixComputerRuntimeSlotSchema, targetSlot: MatrixComputerRuntimeSlotSchema,
  targetMachineId: id, selector: z.string().regex(/^[0-9a-f]{64}$/),
});
export type MissionWorkerGrant = z.infer<typeof MissionWorkerGrantClaims>;

/** Hash a validated selector so a 100-ID page also fits in one HTTP header. */
export function missionWorkerSelector(query: MissionGoalWorkersQuery): string {
  const ids = query.operation === "agents.goals.get" ? [query.goalId] : [...query.goalIds].sort();
  return createHash("sha256").update(JSON.stringify([query.operation, query.runtimeSlot, ids])).digest("hex");
}
