import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { MISSION_WORKER_SOURCE_HEADER, MISSION_WORKER_BROKER_PATH, MissionWorkerBrokerRequest } from "@matrix-os/contracts/mission-worker-grant";
import { isApiAccessTokenLive } from "../api-tokens/access-keys.js";
import { getActiveUserMachineByClerkId } from "../database/user-machines.js";
import { buildRuntimeAuthToken, timingSafeTokenEquals } from "../platform-token.js";
import { readPlacementRows } from "./computers.js";
import { readMissionWorkerAdmission } from "./mission-worker-admission.js";
import { sendMissionWorkerQuery } from "./mission-worker-channel.js";
import type { PlatformPublicApiDeps } from "./routes.js";

export function missionWorkerBrokerRoutes(deps: PlatformPublicApiDeps) {
  const routes = new Hono();
  routes.post(MISSION_WORKER_BROKER_PATH, bodyLimit({ maxSize: 16 * 1024 }), async c => {
    c.header("cache-control", "no-store");
    const denied = () => c.json({ status: "denied" } as const, 403);
    const unavailable = () => c.json({ status: "unavailable" } as const, 503);
    const ticket = c.req.header(MISSION_WORKER_SOURCE_HEADER);
    const auth = c.req.header("authorization");
    if (!ticket || !auth || auth.length > 512 || c.req.header("cookie")) return denied();
    try {
      const parsed = MissionWorkerBrokerRequest.safeParse(await c.req.json());
      if (!parsed.success) return c.json({ status: "denied" }, 400);
      const { query, ownerId, sourceSlot, tokenId } = parsed.data;
      const admission = await readMissionWorkerAdmission(ticket, deps.platformSecret, query);
      if (!admission) return denied();
      const { sub, slot, caller } = admission;
      if (sub !== ownerId || slot !== sourceSlot || tokenId !== (caller.kind === "token" ? caller.tokenId : null)) return denied();
      const source = await getActiveUserMachineByClerkId(deps.db, sub, slot);
      if (!source || source.machineId !== admission.machineId || source.status !== "running"
        || !timingSafeTokenEquals(auth, `Bearer ${buildRuntimeAuthToken(source, deps.platformSecret)}`)) return denied();
      if (caller.kind === "token" && !await isApiAccessTokenLive(deps.db, { sub, tid: caller.tokenId })) return denied();
      const flags = await deps.gate.resolved(sub);
      if (!flags.studio_v2_api || !flags.studio_v2_agents || !flags.agents_mission_control) return unavailable();
      const rows = await readPlacementRows(deps.db, sub, caller.kind === "token" ? caller.slots : null);
      const target = rows.find(row => row.runtimeSlot === query.runtimeSlot);
      if (!rows.some(row => row.runtimeSlot === slot) || !target) return denied();
      if (target.availability !== "available") return unavailable();
      const machine = await getActiveUserMachineByClerkId(deps.db, sub, query.runtimeSlot);
      if (!machine) return denied();
      const result = await sendMissionWorkerQuery({ ...deps.workerChannel, platformSecret: deps.platformSecret },
        deps.apiAccessKeys, { ownerId: sub, caller: caller.kind === "owner" ? caller : { kind: "token", tokenId: caller.tokenId },
          scope: "agents.read", operation: query.operation, sourceSlot: slot, expiresAt: admission.exp }, machine, query, c.req.raw.signal);
      if (result.status === "denied") return denied();
      return result.status === "ok" ? c.json(result) : unavailable();
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return c.json({ status: "denied" }, 400);
      deps.logRouteError(MISSION_WORKER_BROKER_PATH, error);
      return unavailable();
    }
  });
  return routes;
}
