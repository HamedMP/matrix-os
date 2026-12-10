import { z } from "zod/v4";
import type { ProjectTask, TaskAgentStatus } from "#project-tasks";

/**
 * Studio Tasks (Figma 3e.5): issues assigned to the person from connected Linear teams and GitHub repos,
 * the person's open project-board tasks, and the agent working on each. "Start agent" creates a branch, a
 * terminal tab and a linked chat; it works on project-board tasks only (spec 2797).
 */
const Text = (max: number) => z.string().trim().min(1).max(max);
const Id = z.string().regex(/^[A-Za-z0-9_:#.-]{1,140}$/);
const ProjectSlug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

export const TASK_LIMITS = { sourcesMax: 20, tasksMax: 200, pageSize: 50 } as const;

export const TaskSourceSchema = z.strictObject({
  id: Id,
  /** `board`: a Matrix project board task with no linked issue. */
  kind: z.enum(["linear", "github", "board"]),
  /** "Linear · ENG", "GitHub · matrix-os", "Board · kiki". */
  label: Text(60),
});
export type TaskSource = z.infer<typeof TaskSourceSchema>;

export const TaskAgentSchema = z.strictObject({
  /** "claude", "codex". */
  agent: Text(40),
  status: z.enum(["working", "needs-you", "done", "failed"]),
});

export const TaskSchema = z.strictObject({
  id: Id,
  sourceId: Id,
  /** "ENG-742", "#3761". */
  key: Text(24),
  title: Text(200),
  project: Text(80),
  /** The source's own state words: "In progress", "Todo", "Open", "Backlog". */
  state: Text(40),
  agent: TaskAgentSchema.nullable(),
  /** The task's own chat, which Open shows. */
  chatId: z.string().regex(/^chat_[A-Za-z0-9_-]{1,128}$/).nullable().optional(),
  /**
   * The issue's page, set only on issues read from Linear or GitHub directly. Those rows have no
   * board task, so Studio offers no Start agent on them yet; it links to the issue instead.
   */
  url: z.url({ protocol: /^https$/ }).max(500).optional(),
  /** The project board a board task lives on; Start agent starts it there. Absent on Linear and GitHub issues. */
  projectSlug: ProjectSlug.optional(),
});
export type Task = z.infer<typeof TaskSchema>;

export const TaskSourceListSchema = z.strictObject({ items: z.array(TaskSourceSchema).max(TASK_LIMITS.sourcesMax) });
export const TaskListSchema = z.strictObject({ items: z.array(TaskSchema).max(TASK_LIMITS.tasksMax) });

/** An opaque page position in the merged list (at most `tasksMax` rows). */
export const TaskCursorSchema = z.string().regex(/^[1-9][0-9]{0,2}$/);
/** `tasks.assigned.list`: one page of the merged list, optionally one source's rows only. */
export const AssignedTasksQuerySchema = z.strictObject({ source: Id.optional(), cursor: TaskCursorSchema.optional() });
export type AssignedTasksQuery = z.infer<typeof AssignedTasksQuerySchema>;
export const AssignedTasksPageSchema = z.strictObject({
  items: z.array(TaskSchema).max(TASK_LIMITS.pageSize),
  nextCursor: TaskCursorSchema.nullable(),
});
export type AssignedTasksPage = z.infer<typeof AssignedTasksPageSchema>;

export interface TaskClient {
  sources(signal?: AbortSignal): Promise<z.infer<typeof TaskSourceListSchema>>;
  list(signal?: AbortSignal): Promise<z.infer<typeof TaskListSchema>>;
  /** Creates a branch, a terminal tab and a linked chat, and starts the default agent. Returns the task with its agent. */
  startAgent(taskId: string): Promise<Task>;
}

const BOARD_STATE_WORDS: Record<ProjectTask["status"], string> = {
  backlog: "Backlog", todo: "Todo", in_progress: "In progress", in_review: "In review", done: "Done", canceled: "Canceled",
};
const BOARD_AGENT_STATUS: Partial<Record<TaskAgentStatus, NonNullable<Task["agent"]>["status"]>> = {
  working: "working", blocked: "needs-you", error: "failed", done: "done",
};

/** Whether a board task is open, not archived, and assigned to `actor` (the owner's board actor). */
export function isOpenBoardTaskFor(task: ProjectTask, actor: string): boolean {
  return task.assignee === actor && task.status !== "done" && task.status !== "canceled" && task.archivedAt === null;
}

/** The terminal agent's status when one is attached, otherwise the task's chat; idle means no agent yet. */
function boardAgentOf(task: ProjectTask): Task["agent"] {
  const main = task.sessions.find((s) => s.role === "main" && !s.unavailable);
  const status = main ? BOARD_AGENT_STATUS[main.agentStatus] : undefined;
  if (main && status) return { agent: main.harness ?? "agent", status };
  const chat = BOARD_AGENT_STATUS[task.chatStatus];
  return chat ? { agent: "Matrix", status: chat } : null;
}

/** A board task's source: its linked Linear team when there is one, otherwise its board. */
export function boardTaskSource(task: ProjectTask, project: { slug: string; name: string }): TaskSource {
  const team = task.externalLink?.key.split("-")[0]?.replace(/[^A-Za-z0-9]/g, "");
  if (task.externalLink && team) return { id: `linear-${team}`.slice(0, 140), kind: "linear", label: `Linear · ${team}`.slice(0, 60) };
  return { id: `board-${project.slug}`, kind: "board", label: `Board · ${project.name}`.slice(0, 60) };
}

/** One Tasks row for a board task, keyed by its linked Linear issue when there is one; null for an unsupported shape. */
export function boardTaskRow(task: ProjectTask, project: { slug: string; name: string }): Task | null {
  const parsed = TaskSchema.safeParse({
    id: task.id, sourceId: boardTaskSource(task, project).id, key: task.externalLink?.key ?? task.key,
    title: task.title.slice(0, 200), project: project.name.slice(0, 80), state: BOARD_STATE_WORDS[task.status],
    agent: boardAgentOf(task), chatId: task.chatId, projectSlug: project.slug,
  });
  return parsed.success ? parsed.data : null;
}
