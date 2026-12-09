import { z } from "zod/v4";

/**
 * Studio Tasks (Figma 3e.5): issues assigned to the person from connected Linear teams and GitHub repos,
 * and the agent working on each. "Start agent" creates a branch, a terminal tab and a linked chat.
 * Phase 1 serves fixtures; the producers (integrations + WS-4 agent runs) fill it later.
 */
const Text = (max: number) => z.string().trim().min(1).max(max);
const Id = z.string().regex(/^[A-Za-z0-9_:#.-]{1,140}$/);

export const TASK_LIMITS = { sourcesMax: 20, tasksMax: 200 } as const;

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
});
export type Task = z.infer<typeof TaskSchema>;

export const TaskSourceListSchema = z.strictObject({ items: z.array(TaskSourceSchema).max(TASK_LIMITS.sourcesMax) });
export const TaskListSchema = z.strictObject({ items: z.array(TaskSchema).max(TASK_LIMITS.tasksMax) });

export interface TaskClient {
  sources(signal?: AbortSignal): Promise<z.infer<typeof TaskSourceListSchema>>;
  list(signal?: AbortSignal): Promise<z.infer<typeof TaskListSchema>>;
  /** Creates a branch, a terminal tab and a linked chat, and starts the default agent. Returns the task with its agent. */
  startAgent(taskId: string): Promise<Task>;
}
