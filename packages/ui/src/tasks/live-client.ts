import type { StudioTaskGateway } from "@matrix-os/client";
import { StartTaskResponseSchema } from "@matrix-os/contracts/project-tasks";
import { boardTaskRow, TaskListSchema, TaskSourceListSchema, TASK_LIMITS, type Task, type TaskClient } from "@matrix-os/contracts/tasks";

/**
 * Studio Tasks on real data (Figma 3e.5, spec 2797): the gateway's `tasks.*` operations list what is assigned to
 * the person (open project-board tasks plus their Linear and GitHub issues) and the source chips. Start agent
 * prepares a board task's chat on a new branch through the board's own start action. Linear and GitHub issues
 * with no board task carry a `url` instead; the page links to them and offers no Start agent yet.
 */
export interface LiveTaskClientOptions {
  /** `createStudioTaskGateway(hostRequest)` from `@matrix-os/client`. */
  gateway: Pick<StudioTaskGateway, "listTaskSources" | "listAssignedTasks" | "startTask">;
}

const UNAVAILABLE = "Tasks are unavailable right now.";
const BOARD_ONLY = "Start agent works on project board tasks.";
/** A full list is at most this many pages; a gateway that keeps offering more is cut off here. */
const PAGES_MAX = Math.ceil(TASK_LIMITS.tasksMax / TASK_LIMITS.pageSize);

function requestId(): string {
  const raw = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `req_${raw.replace(/[^A-Za-z0-9_-]/g, "")}`;
}

function logged(what: string, failure: unknown): Error {
  console.warn(`[tasks] ${what} unavailable`, failure instanceof Error ? failure.name : "UnknownError");
  return new Error(UNAVAILABLE);
}

export function createLiveTaskClient(options: LiveTaskClientOptions): TaskClient {
  /** The board task behind each listed row, for Start. Bounded by the list size. */
  const boardOf = new Map<string, { slug: string; name: string }>();
  const pendingStarts = new Map<string, string>();
  const { gateway } = options;

  return {
    async list(signal) {
      const rows: Task[] = [];
      let cursor: string | undefined;
      try {
        for (let page = 0; page < PAGES_MAX; page++) {
          const result = await gateway.listAssignedTasks(cursor ? { cursor } : {}, signal);
          rows.push(...result.items.slice(0, TASK_LIMITS.tasksMax - rows.length));
          if (!result.nextCursor || rows.length >= TASK_LIMITS.tasksMax) break;
          cursor = result.nextCursor;
        }
      } catch (failure: unknown) {
        throw logged("tasks", failure);
      }
      boardOf.clear();
      for (const row of rows) if (row.projectSlug) boardOf.set(row.id, { slug: row.projectSlug, name: row.project });
      return TaskListSchema.parse({ items: rows });
    },
    async sources(signal) {
      try {
        return TaskSourceListSchema.parse(await gateway.listTaskSources(signal));
      } catch (failure: unknown) {
        throw logged("sources", failure);
      }
    },
    async startAgent(taskId) {
      const project = boardOf.get(taskId);
      if (!project) throw new Error(BOARD_ONLY);
      // A start that timed out after the gateway began keeps its id, so a retry resumes it.
      const clientRequestId = pendingStarts.get(taskId) ?? requestId();
      pendingStarts.set(taskId, clientRequestId);
      const started = StartTaskResponseSchema.parse(await gateway.startTask(project.slug, taskId, { kind: "chat", clientRequestId }));
      pendingStarts.delete(taskId);
      const mapped = boardTaskRow(started.task, project);
      if (!mapped) throw new Error(UNAVAILABLE);
      return mapped;
    },
  };
}
