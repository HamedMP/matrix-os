import type {
  ActorRef, BoardMember, BoardSettings, ProjectTask, TaskActivity, TaskComment, TaskPriority, TaskSession, TaskStatus,
} from "./types.js";

export interface CreateTaskInput {
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  assignee?: ActorRef | null;
  labels?: readonly string[];
  /** Places the new card directly after this one; otherwise it goes to the top of the column. */
  afterTaskId?: string;
  /** Lets a retry after a lost response return the same task instead of a duplicate. */
  clientRequestId: string;
}

export interface UpdateTaskInput {
  title?: string;
  description?: string;
  priority?: TaskPriority;
  assignee?: ActorRef | null;
  labels?: readonly string[];
  dueAt?: string | null;
  parentTaskId?: string | null;
  blockedBy?: readonly string[];
}

export interface MoveTaskInput {
  status: TaskStatus;
  /** Neighbours in the target column after the move; both absent means an empty column. */
  afterTaskId?: string;
  beforeTaskId?: string;
}

export interface ListTasksQuery {
  includeArchived?: boolean;
}

export interface StartSessionInput {
  kind: "chat" | "terminal";
  harness?: string;
}

/** A chat or terminal tab in the project that is not yet bound to a task. */
export interface AttachableSession {
  ref: string;
  kind: "chat" | "terminal";
  title: string;
}

export interface TaskGitSummary {
  branch: string | null;
  dirty: boolean;
  ahead: number;
  behind: number;
  changedFiles: number;
  /** `unavailable` when `gh` is missing or signed out on the owner's computer. */
  prStatus: "ok" | "unavailable";
}

/** Thrown for a lost optimistic-concurrency race; carries the server's copy. */
export class TaskConflictError extends Error {
  constructor(readonly current: ProjectTask) {
    super("task_conflict");
    this.name = "TaskConflictError";
  }
}

export const GENERIC_BOARD_ERROR = "Something went wrong. Try again.";

/** A failed request. The message is generic and safe to show; callers may replace the generic one with their own. */
export class ProjectBoardRequestError extends Error {
  constructor(message = GENERIC_BOARD_ERROR) {
    super(message);
    this.name = "ProjectBoardRequestError";
  }
}

/**
 * Everything the board UI needs from a project's task store. The owner's view
 * talks to `/api/projects/:slug/tasks`, a shared project to
 * `/api/collaboration/scopes/:scopeId/tasks`; the prototype uses the fixture.
 * `subscribe` delivers change signals only: callers refetch what they show.
 */
export interface ProjectBoardClient {
  readonly projectId: string;
  listTasks(query?: ListTasksQuery): Promise<readonly ProjectTask[]>;
  getTask(taskId: string): Promise<ProjectTask>;
  createTask(input: CreateTaskInput): Promise<ProjectTask>;
  /** Rejects with `TaskConflictError` when `baseRevision` is stale. */
  updateTask(taskId: string, baseRevision: number, input: UpdateTaskInput): Promise<ProjectTask>;
  moveTask(taskId: string, input: MoveTaskInput): Promise<ProjectTask>;
  archiveTask(taskId: string, archived: boolean): Promise<ProjectTask>;
  deleteTask(taskId: string): Promise<void>;
  listComments(taskId: string): Promise<readonly TaskComment[]>;
  addComment(taskId: string, body: string): Promise<TaskComment>;
  listActivity(taskId: string): Promise<readonly TaskActivity[]>;
  startSession(taskId: string, input: StartSessionInput): Promise<TaskSession>;
  listAttachableSessions(): Promise<readonly AttachableSession[]>;
  attachSession(taskId: string, session: AttachableSession): Promise<TaskSession>;
  getGitSummary(taskId: string): Promise<TaskGitSummary>;
  createPullRequest(taskId: string): Promise<ProjectTask>;
  listMembers(): Promise<readonly BoardMember[]>;
  getSettings(): Promise<BoardSettings>;
  /** Returns an unsubscribe function. */
  subscribe(listener: (event: ProjectBoardEvent) => void): () => void;
}

export type ProjectBoardEvent =
  | { type: "task.created" | "task.updated" | "task.moved" | "task.deleted"; taskId: string; revision: number }
  | { type: "task.comment_added"; taskId: string; revision: number };
