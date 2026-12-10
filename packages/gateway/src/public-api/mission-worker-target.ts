import type { KeyObject } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { errors, jwtVerify } from "jose";
import { MissionGoalWorkersQuerySchema, parseMissionGoalWorkersReply,
  type MissionGoalWorkersQuery, type MissionGoalWorkersReply } from "@matrix-os/contracts/mission-goal-workers";
import { MISSION_WORKER_AUDIENCE, MISSION_WORKER_HEADER, MISSION_WORKER_ISSUER, MISSION_WORKER_TTL_SECONDS,
  MissionWorkerGrantClaims, missionWorkerSelector } from "@matrix-os/contracts/mission-worker-grant";

interface TargetOptions {
  local(): { ownerId: string; runtimeSlot: string; machineId: string } | null;
  verificationKey(): Promise<KeyObject | null>;
  isEnabled(): Promise<boolean>;
  isTokenRevoked(tokenId: string): boolean;
  read(ownerId: string, query: MissionGoalWorkersQuery, signal: AbortSignal): Promise<MissionGoalWorkersReply>;
  now?: () => number;
}

export function createMissionWorkerTargetRoutes(options: TargetOptions) {
  const routes = new Hono();
  const clock = options.now ?? (() => Math.floor(Date.now() / 1000));
  routes.post("/", bodyLimit({ maxSize: 16 * 1024 }), async c => {
    const unavailable = () => c.json({ status: "unavailable" } as const, 503);
    const denied = () => c.json({ status: "denied" } as const, 403);
    const token = c.req.header(MISSION_WORKER_HEADER);
    if (!token || token.length > 4096) return denied();
    try {
      if (!(await options.isEnabled())) return unavailable();
      const local = options.local();
      const key = await options.verificationKey();
      if (!local || !key) return unavailable();
      const now = clock();
      const { payload } = await jwtVerify(token, key, {
        issuer: MISSION_WORKER_ISSUER, audience: MISSION_WORKER_AUDIENCE,
        algorithms: ["RS256"], typ: "matrix-mission-worker+jwt", currentDate: new Date(now * 1000),
      });
      const parsed = MissionWorkerGrantClaims.safeParse(payload);
      if (!parsed.success) return denied();
      const grant = parsed.data;
      if (grant.iat > now || grant.exp <= now || grant.exp - grant.iat > MISSION_WORKER_TTL_SECONDS
        || grant.sub !== local.ownerId || grant.targetMachineId !== local.machineId || grant.targetSlot !== local.runtimeSlot) return denied();
      if (grant.caller.kind === "token" && options.isTokenRevoked(grant.caller.tokenId)) return denied();
      const query = MissionGoalWorkersQuerySchema.safeParse(await c.req.json());
      if (!query.success || query.data.runtimeSlot !== grant.targetSlot || query.data.operation !== grant.operation
        || missionWorkerSelector(query.data) !== grant.selector) return denied();
      const remaining = grant.exp - clock();
      if (remaining <= 0) return denied();
      const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(Math.min(4000, remaining * 1000))]);
      signal.throwIfAborted();
      const aborted = Promise.withResolvers<MissionGoalWorkersReply>();
      const onAbort = () => aborted.resolve({ status: "unavailable" });
      signal.addEventListener("abort", onAbort, { once: true });
      let result: MissionGoalWorkersReply;
      try {
        result = parseMissionGoalWorkersReply(query.data, await Promise.race([
          options.read(grant.sub, query.data, signal), aborted.promise,
        ]));
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
      if (signal.aborted || clock() >= grant.exp) return unavailable();
      if (result.status === "denied") return denied();
      return result.status === "ok" ? c.json(result) : unavailable();
    } catch (error: unknown) {
      if (error instanceof errors.JOSEError || error instanceof SyntaxError) return denied();
      console.warn("[mission-workers] target unavailable", error instanceof Error ? error.name : "UnknownError");
      return unavailable();
    }
  });
  return routes;
}
