/**
 * Installed Electron apps from before the board read `GET …/tasks?limit=100`
 * and drop every task that is not in the old shape, so a gateway upgrade would
 * empty their projects. That request, and their session link, get old answers.
 * Remove once no supported desktop release predates the board.
 */
import { z } from "zod/v4";
import type { ProjectTask, TaskStatus } from "@matrix-os/contracts/project-tasks";

const LEGACY_STATUS: Record<TaskStatus, "todo" | "running" | "waiting" | "complete"> = {
  backlog: "todo", todo: "todo", in_progress: "running", in_review: "waiting", done: "complete", canceled: "complete",
};

/** The old app sends exactly this. The board UI always sends `includeArchived`, and the task client pages by 50. */
export function isLegacyListQuery(query: Record<string, string>): boolean {
  return query.limit === "100" && Object.keys(query).every((key) => key === "limit" || key === "cursor");
}

/** The old app's link of a session it just started. It sends no revision; the board's own update needs one. */
export const LegacyLinkBodySchema = z.object({
  linkedSessionId: z.string().regex(/^sess_[A-Za-z0-9_-]{1,128}$/),
  /** Accepted and ignored: it repeats the worktree the task already has. */
  linkedWorktreeId: z.string().regex(/^wt_[A-Za-z0-9_-]{1,128}$/).optional(),
  status: z.enum(["todo", "running", "waiting", "blocked", "complete", "archived"]).optional(),
}).strict();

export function isLegacyLinkBody(body: unknown): boolean {
  return typeof body === "object" && body !== null && "linkedSessionId" in body && !("baseRevision" in body);
}

export function toLegacyTask(task: ProjectTask, projectSlug: string): Record<string, unknown> {
  const terminal = task.sessions.find((session) => session.kind === "terminal" && !session.unavailable);
  const [, workspaceId, tabId] = terminal?.ref.split(".") ?? [];
  return {
    id: task.id, projectSlug, title: task.title, description: task.description,
    status: LEGACY_STATUS[task.status], priority: task.priority === "none" ? "normal" : task.priority,
    order: task.number, parentTaskId: task.parentTaskId,
    // The old app resolves a tab key the same way it resolves a session id.
    linkedSessionId: workspaceId && tabId ? `${workspaceId}:${tabId}` : null,
    linkedWorktreeId: task.worktreeId, previewIds: [], tags: task.labels,
    createdAt: task.createdAt, updatedAt: task.updatedAt, revision: task.revision,
  };
}
