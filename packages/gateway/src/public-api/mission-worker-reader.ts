import { MissionGoalWorkersQuerySchema, parseMissionGoalWorkersReply, type ReadMissionGoalWorkers } from "@matrix-os/contracts/mission-goal-workers";
import { MISSION_WORKER_BROKER_PATH, MISSION_WORKER_SOURCE_HEADER } from "@matrix-os/contracts/mission-worker-grant";
import { requireSecureCollaborationPlatformBaseUrl } from "../collaboration/platform-base-url.js";
import { readBoundedBody } from "../bounded-response-body.js";
import type { PublicApiCaller } from "./routes.js";

export function bindMissionWorkerReader(env: NodeJS.ProcessEnv, request: Request, caller: PublicApiCaller, operation: string,
  input: unknown, fetcher: typeof fetch = fetch): ReadMissionGoalWorkers | undefined {
  if (operation !== "agents.goals.list" && operation !== "agents.goals.get") return undefined;
  const ticket = request.headers.get(MISSION_WORKER_SOURCE_HEADER);
  if (!ticket || (caller.kind !== "token" && caller.principal.source !== "platform-verified")) return undefined;
  const goalId = input && typeof input === "object" && "goalId" in input ? input.goalId : undefined;
  return async (query, signal) => {
    const parsed = MissionGoalWorkersQuerySchema.safeParse(query);
    if (!parsed.success || query.operation !== operation || (query.operation === "agents.goals.get" && query.goalId !== goalId)
      || (caller.kind === "token" && caller.claims.cmp && !caller.claims.cmp.includes(query.runtimeSlot))) return { status: "denied" };
    if (!env.PLATFORM_INTERNAL_URL || !env.MATRIX_AUTH_TOKEN) return { status: "unavailable" };
    try {
      const url = new URL(MISSION_WORKER_BROKER_PATH, requireSecureCollaborationPlatformBaseUrl(env.PLATFORM_INTERNAL_URL));
      const response = await fetcher(url, { method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
        headers: { authorization: `Bearer ${env.MATRIX_AUTH_TOKEN}`, "content-type": "application/json", [MISSION_WORKER_SOURCE_HEADER]: ticket },
        body: JSON.stringify({ ownerId: caller.principal.userId, sourceSlot: env.MATRIX_RUNTIME_SLOT || "primary",
          tokenId: caller.kind === "token" ? caller.claims.tid : null, query: parsed.data }) });
      if (!response.ok) {
        await response.body?.cancel();
        return { status: response.status === 401 || response.status === 403 ? "denied" : "unavailable" };
      }
      return parseMissionGoalWorkersReply(parsed.data, JSON.parse(await readBoundedBody(response, 256 * 1024)));
    } catch (error: unknown) {
      console.warn("[mission-workers] broker unavailable", error instanceof Error ? error.name : "UnknownError");
      return { status: "unavailable" };
    }
  };
}
