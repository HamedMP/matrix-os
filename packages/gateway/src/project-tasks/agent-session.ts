import { CanonicalChatRunIdSchema } from "@matrix-os/contracts";
import { PROJECT_TASK_SESSION_PATH, ProjectTaskSessionSchema, type ProjectTaskSessionBinding } from "@matrix-os/contracts/project-tasks";
import type { ChatRepository } from "../chat/repository.js";
import type { createProjectManager } from "../project-manager.js";
import { ProjectTaskError } from "./errors.js";
import type { ProjectTaskRepository } from "./repository.js";

const SLUG = "[a-z0-9][a-z0-9-]{0,62}";
const TASK_ID = "task_[A-Za-z0-9_-]{1,128}";
const BOARD = `/api/projects/(${SLUG})/tasks`;
const BOARD_ROOT = new RegExp(`^${BOARD}$`);
const BOARD_TASK = new RegExp(`^${BOARD}/${TASK_ID}$`);
const BOARD_COMMENTS = new RegExp(`^${BOARD}/${TASK_ID}/comments$`);
const BOARD_ACTIVITY = new RegExp(`^${BOARD}/${TASK_ID}/activity$`);
const BOARD_ACTION = new RegExp(`^${BOARD}/${TASK_ID}/(?:move|start)$`);

/** The board paths used by the run-scoped MCP client. The mounted routes also verify the project. */
export function permitsProjectTaskRunPath(method: string, path: string, readOnly: boolean, slug?: string): boolean {
  const matches = (pattern: RegExp): boolean => {
    const match = pattern.exec(path);
    return match !== null && (slug === undefined || match[1] === slug);
  };
  if (method === "GET") return path === PROJECT_TASK_SESSION_PATH
    || matches(BOARD_ROOT) || matches(BOARD_TASK) || matches(BOARD_COMMENTS) || matches(BOARD_ACTIVITY);
  if (readOnly) return false;
  if (method === "PATCH") return matches(BOARD_TASK);
  return method === "POST" && (matches(BOARD_ROOT) || matches(BOARD_COMMENTS) || matches(BOARD_ACTION));
}

export type ProjectTaskRunSession = ProjectTaskSessionBinding & { chatId: string };

export function createProjectTaskRunSessionResolver(options: {
  chats: Pick<ChatRepository, "get" | "kysely">;
  projects: Pick<ReturnType<typeof createProjectManager>, "getProjectById">;
  tasks: Pick<ProjectTaskRepository, "findByChatAny">;
}): (ownerId: string, runId: string) => Promise<ProjectTaskRunSession | null> {
  return async (ownerId, runId) => {
    const id = CanonicalChatRunIdSchema.safeParse(runId);
    if (!id.success) return null;
    const run = await options.chats.kysely.selectFrom("chat_runs")
      .innerJoin("chats", "chats.id", "chat_runs.chat_id")
      .select(["chat_runs.chat_id", "chat_runs.project_id"])
      .where("chat_runs.id", "=", id.data)
      .where("chat_runs.status", "in", ["accepted", "running"])
      .where("chats.owner_type", "=", "personal")
      .where("chats.owner_id", "=", ownerId)
      .where("chats.lifecycle", "=", "active")
      .where("chats.collaboration", "is", null)
      .whereRef("chats.project_id", "=", "chat_runs.project_id")
      .executeTakeFirst();
    if (!run?.project_id) return null;
    const chat = await options.chats.get({ type: "personal", ownerId }, run.chat_id);
    if (!chat || chat.chat.lifecycle !== "active" || chat.chat.collaboration || chat.projectId !== run.project_id) return null;
    const project = await options.projects.getProjectById({ type: "user", id: ownerId }, run.project_id);
    if (!project.ok) {
      if (project.status === 404) return null;
      throw new ProjectTaskError("board_unavailable");
    }
    const task = await options.tasks.findByChatAny(ownerId, run.chat_id);
    const session = ProjectTaskSessionSchema.parse({
      projectId: project.project.id,
      projectSlug: project.project.slug,
      ...(task?.project_id === project.project.id && task.deleted_at === null ? { taskId: task.id } : {}),
    });
    return { ...session, chatId: run.chat_id };
  };
}
