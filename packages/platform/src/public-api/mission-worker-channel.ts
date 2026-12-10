import { parseMissionGoalWorkersReply, type MissionGoalWorkersQuery, type MissionGoalWorkersReply } from "@matrix-os/contracts/mission-goal-workers";
import { MISSION_WORKER_HEADER, MISSION_WORKER_TARGET_PATH } from "@matrix-os/contracts/mission-worker-grant";
import type { ApiAccessKeys } from "../api-tokens/access-keys.js";
import { readBoundedHostJson } from "../speech/host-readiness.js";
import { runtimeHostChannel, type RuntimeHostChannelOptions, type RuntimeHostMachine } from "../substrates/runtime-host-channel.js";
import { issueMissionWorkerGrant } from "./mission-worker-grant.js";

type OriginalAdmission = Omit<Parameters<typeof issueMissionWorkerGrant>[1], "targetSlot" | "targetMachineId">;

/** Called after the broker rechecks the caller and placement. Only the destination's
 * machine bearer and this selector's grant travel through the substrate channel. */
export async function sendMissionWorkerQuery(channel: RuntimeHostChannelOptions, keys: ApiAccessKeys | null,
  admission: OriginalAdmission, machine: RuntimeHostMachine & { clerkUserId: string; machineId: string; runtimeSlot: string },
  query: MissionGoalWorkersQuery, signal: AbortSignal): Promise<MissionGoalWorkersReply> {
  if (machine.clerkUserId !== admission.ownerId || machine.runtimeSlot !== query.runtimeSlot || query.operation !== admission.operation) {
    return { status: "denied" };
  }
  if (!channel.platformSecret || keys?.algorithm !== "RS256" || machine.status !== "running" || signal.aborted) {
    return { status: "unavailable" };
  }
  try {
    const grant = await issueMissionWorkerGrant(keys, {
      ...admission, targetSlot: machine.runtimeSlot, targetMachineId: machine.machineId,
    }, query);
    if (!grant) return { status: "denied" };
    const fetchImpl = channel.fetchImpl ?? fetch;
    const send = runtimeHostChannel({ ...channel, fetchImpl: (resource, init) => {
      const headers = new Headers(init?.headers);
      headers.set(MISSION_WORKER_HEADER, grant);
      return fetchImpl(resource, { ...init, headers });
    } }, machine);
    if (!send) return { status: "unavailable" };
    const answer = await send({ path: MISSION_WORKER_TARGET_PATH, method: "POST",
      body: JSON.stringify(query), signal, timeoutMs: 4000 });
    if (answer.asleep) return { status: "unavailable" };
    const { response } = answer;
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      return { status: "denied" };
    }
    return parseMissionGoalWorkersReply(query, await readBoundedHostJson(response, 256 * 1024));
  } catch (error: unknown) {
    console.warn("[mission-workers] target channel unavailable", error instanceof Error ? error.name : "UnknownError");
    return { status: "unavailable" };
  }
}
