/**
 * Control Tower channel (spec 2730 "Control Tower UI"): the mirror only signals a refetch; `post` steers a thread for a caller
 * the coordinator's access port resolved, with the member routes' rules: run threads by project, direct threads owner-only.
 */
import { factoryErrorBody, type FactoryErrorCode, type FactoryErrorResponse, type FactoryThreadMessage } from "@matrix-os/contracts/factory";
import { toFactoryThreadMessage } from "../../store/mappers.js";
import type { FactoryRepository } from "../../store/repository.js";
import type { FactoryThreads } from "../thread-service.js";
import type { ThreadChannelAdapter } from "../types.js";

/** Marks Control Tower as holding every message; the thread service's `message.created` event makes it refetch. */
export function createControlTowerThreadAdapter(): ThreadChannelAdapter {
  return { channel: "control_tower", mirrorsPeople: true, deliver: async () => "delivered" };
}

/** The caller as the coordinator's access port resolved it; `projectIds` are the projects it may steer (the owner gets `all`). */
export interface ControlTowerCaller { userId: string; name?: string | null; owner: boolean; projectIds: readonly string[] | "all" }

export interface ControlTowerPostInput {
  caller: ControlTowerCaller; target: { threadId: string } | { runId: string } | { employeeId: string }; clientMessageId: string; body: string; questionId?: string;
}

export type ControlTowerPostResult =
  | { status: 200 | 201; body: { message: FactoryThreadMessage; duplicate: boolean } }
  | { status: 400 | 403 | 404 | 413 | 429; body: FactoryErrorResponse };

const ERROR_STATUS: Record<string, { status: 400 | 403 | 404 | 413 | 429; code: FactoryErrorCode }> = {
  not_found: { status: 404, code: "not_found" }, rate_limited: { status: 429, code: "rate_limited" },
  payload_too_large: { status: 413, code: "payload_too_large" }, dropped_own_event: { status: 400, code: "invalid_request" },
};

function safeActor(userId: string): string {
  return `user:${userId.replace(/[^A-Za-z0-9_.:@-]/g, "_").slice(0, 190)}`;
}

export function createControlTowerMessages(options: { store: FactoryRepository; threads: FactoryThreads }) {
  const { store, threads } = options;

  const isOwner = (caller: ControlTowerCaller) => caller.owner || caller.projectIds === "all";

  async function threadFor(caller: ControlTowerCaller, target: ControlTowerPostInput["target"]) {
    if ("threadId" in target) return store.getThread(target.threadId);
    if ("runId" in target) return store.threadForRun(target.runId);
    if (!isOwner(caller)) return undefined;
    const existing = await store.threadForEmployee(target.employeeId);
    if (existing) return existing;
    if (!(await store.getEmployee(target.employeeId))) return undefined;
    const opened = await threads.openEmployeeThread({ id: target.employeeId });
    return store.getThread(opened.threadId);
  }

  /** The owner steers every thread; a member only run threads on their projects, never a direct thread. */
  async function mayPost(caller: ControlTowerCaller, runId: string | null): Promise<boolean> {
    const run = !isOwner(caller) && runId ? await store.getRun(runId) : undefined;
    return isOwner(caller) || Boolean(run && caller.projectIds.includes(run.project_id));
  }

  return {
    async post(input: ControlTowerPostInput): Promise<ControlTowerPostResult> {
      const thread = await threadFor(input.caller, input.target);
      // A thread the caller cannot steer looks the same as a missing one.
      if (!thread || !(await mayPost(input.caller, thread.run_id))) return { status: 404, body: factoryErrorBody("not_found") };
      const result = await threads.receiveMessage({
        // Keyed per caller as on the member route, so another caller's message is never matched as a duplicate.
        threadId: thread.id, channel: "control_tower", sourceId: `ct:${input.caller.userId}:${input.clientMessageId}`, author: safeActor(input.caller.userId),
        authorName: input.caller.name ?? null, member: true, body: input.body, questionId: input.questionId,
      });
      // The caller's id reused on another thread does not return that thread's message.
      if (!result.ok || result.message.thread_id !== thread.id) {
        const mapped = (result.ok ? undefined : ERROR_STATUS[result.code]) ?? { status: 400 as const, code: "invalid_request" as const };
        return { status: mapped.status, body: factoryErrorBody(mapped.code) };
      }
      return { status: result.duplicate ? 200 : 201, body: { message: toFactoryThreadMessage(result.message), duplicate: result.duplicate } };
    },
  };
}
