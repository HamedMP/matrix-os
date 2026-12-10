import { SignJWT } from "jose";
import { MissionGoalWorkersQuerySchema, type MissionGoalWorkersQuery } from "@matrix-os/contracts/mission-goal-workers";
import {
  MISSION_WORKER_AUDIENCE, MISSION_WORKER_ISSUER, MISSION_WORKER_TTL_SECONDS,
  MissionWorkerGrantClaims, missionWorkerSelector, type MissionWorkerGrant,
} from "@matrix-os/contracts/mission-worker-grant";
import type { ApiAccessKeys } from "../api-tokens/access-keys.js";

type WorkerAdmission = Pick<MissionWorkerGrant, "caller" | "scope" | "sourceSlot" | "targetSlot" | "targetMachineId" | "operation">
  & { ownerId: string; expiresAt: number };

/** The broker supplies the original admission and its freshly authorized destination. */
export async function issueMissionWorkerGrant(keys: ApiAccessKeys | null, admission: WorkerAdmission,
  input: MissionGoalWorkersQuery, now = Math.floor(Date.now() / 1000)): Promise<string | null> {
  const query = MissionGoalWorkersQuerySchema.safeParse(input);
  if (keys?.algorithm !== "RS256" || !query.success || query.data.operation !== admission.operation
    || query.data.runtimeSlot !== admission.targetSlot || !Number.isSafeInteger(admission.expiresAt) || admission.expiresAt <= now) return null;
  const claims = MissionWorkerGrantClaims.safeParse({
    iss: MISSION_WORKER_ISSUER, aud: MISSION_WORKER_AUDIENCE, sub: admission.ownerId,
    iat: now, exp: Math.min(now + MISSION_WORKER_TTL_SECONDS, admission.expiresAt),
    caller: admission.caller, operation: admission.operation, scope: admission.scope,
    sourceSlot: admission.sourceSlot, targetSlot: admission.targetSlot, targetMachineId: admission.targetMachineId,
    selector: missionWorkerSelector(query.data),
  });
  if (!claims.success) return null;
  return new SignJWT(claims.data).setProtectedHeader({ alg: "RS256", typ: "matrix-mission-worker+jwt" }).sign(keys.signingKey);
}
