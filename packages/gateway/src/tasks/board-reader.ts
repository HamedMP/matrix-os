import { ListTasksQuerySchema, TASK_LIMITS as BOARD_LIMITS, type ProjectTask } from "@matrix-os/contracts/project-tasks";
import { boardTaskRow, boardTaskSource, isOpenBoardTaskFor, type Task, type TaskSource } from "@matrix-os/contracts/tasks";
import { ownerActor } from "../project-tasks/members.js";
import type { TaskCaller } from "../project-tasks/service.js";
import type { OwnerScope } from "../state-ops.js";

/** Boards read for one list; the most recently updated projects first. */
export const BOARD_PROJECTS_MAX = 20;

export interface BoardRows {
  rows: Array<{ task: Task; source: TaskSource; linkedKey: string | null }>;
  /** Projects whose board could not be read; the caller logs them. */
  failed: number;
  /** Projects read. */
  read: number;
}

export interface BoardTaskReader {
  /** The owner's open board tasks. Throws when the boards cannot be read at all. */
  read(ownerId: string): Promise<BoardRows>;
}

/**
 * Studio Tasks rows from the owner's project boards (spec 2699): open, unarchived tasks assigned to the
 * owner's board actor. One board failing leaves the others.
 */
export function createBoardTaskReader(deps: {
  projects: { listManagedProjects(input: { visibility?: "active"; ownerScope?: OwnerScope }): Promise<{ projects: Array<{ slug: string; name: string }> }> };
  service: () => { listTasks(caller: TaskCaller, slug: string, query: ReturnType<typeof ListTasksQuerySchema.parse>): Promise<{ tasks: ProjectTask[] }> } | null;
}): BoardTaskReader {
  return {
    async read(ownerId) {
      const service = deps.service();
      if (!service) throw new Error("Project boards are unavailable");
      const ownerScope: OwnerScope = { type: "user", id: ownerId };
      const actor = ownerActor(ownerScope);
      const caller: TaskCaller = { ownerScope, actor };
      const { projects } = await deps.projects.listManagedProjects({ visibility: "active", ownerScope });
      const listed = projects.slice(0, BOARD_PROJECTS_MAX);
      const query = ListTasksQuerySchema.parse({ assignee: actor, limit: BOARD_LIMITS.listMax });
      const results = await Promise.allSettled(listed.map(async (project) => ({ project, tasks: (await service.listTasks(caller, project.slug, query)).tasks })));
      const rows: BoardRows["rows"] = [];
      let failed = 0;
      for (const result of results) {
        if (result.status === "rejected") { failed++; continue; }
        const { project, tasks } = result.value;
        for (const task of tasks) {
          if (!isOpenBoardTaskFor(task, actor)) continue;
          const mapped = boardTaskRow(task, project);
          if (mapped) rows.push({ task: mapped, source: boardTaskSource(task, project), linkedKey: task.externalLink?.key ?? null });
        }
      }
      if (listed.length > 0 && failed === listed.length) throw new Error("Project boards are unavailable");
      return { rows, failed, read: listed.length };
    },
  };
}
