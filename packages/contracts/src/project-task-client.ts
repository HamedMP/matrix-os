/**
 * One typed client for the project task routes (spec 2699), shared by the
 * `matrix tasks` CLI, the MCP tools and the kernel tools. The transport is
 * injected; callers supply their own authentication. Bodies and responses are
 * validated with the wire contract, and errors carry stable codes only.
 */
import { z } from "zod/v4";
import {
  CommentResponseSchema, CreateCommentBodySchema, CreateTaskBodySchema, ListActivityResponseSchema,
  ListCommentsResponseSchema, ListTasksQuerySchema, ListTasksResponseSchema, MoveTaskBodySchema,
  PROJECT_TASK_ERROR_CODES, ProjectIdSchema, ProjectTaskErrorSchema, projectTasksPath, StartTaskBodySchema,
  StartTaskResponseSchema, TaskIdSchema, TaskResponseSchema, UpdateTaskBodySchema,
  type CreateTaskBody, type ListTasksQuery, type MoveTaskBody, type ProjectTask, type StartTaskBody,
  type TaskActivity, type TaskComment, type TaskSession, type UpdateTaskBody,
} from "#project-tasks";

export const PROJECT_TASK_CLIENT_ERROR_CODES = [
  ...PROJECT_TASK_ERROR_CODES, "unauthorized", "unavailable", "timeout", "invalid_response",
] as const;
export type ProjectTaskClientErrorCode = (typeof PROJECT_TASK_CLIENT_ERROR_CODES)[number];

/** Generic, user-safe text for every client error code. */
export const PROJECT_TASK_CLIENT_MESSAGES: Record<ProjectTaskClientErrorCode, string> = {
  invalid_request: "The task request is not valid.",
  project_not_found: "Project not found.",
  task_not_found: "Task not found.",
  comment_not_found: "Comment not found.",
  task_revision_conflict: "The task changed since it was read. Read it again and retry.",
  task_agent_working: "An agent of this task is still working. Confirm with the user, then retry with force.",
  task_limit_reached: "The board has reached a limit.",
  task_relation_invalid: "That task relation is not allowed.",
  task_forbidden: "This session is not allowed to change that task.",
  board_unavailable: "The project board is unavailable. Try again shortly.",
  board_sync_unavailable: "Board sync is unavailable. Try again shortly.",
  task_session_unavailable: "The task session could not be started. Try again shortly.",
  task_session_not_found: "That chat or terminal was not found in this project.",
  task_session_taken: "That chat or terminal already belongs to another task.",
  unauthorized: "Not authorized to use the project board.",
  unavailable: "The project board is unavailable. Try again shortly.",
  timeout: "The project board did not answer in time. Try again.",
  invalid_response: "The project board returned an unexpected response.",
};

export class ProjectTaskClientError extends Error {
  readonly code: ProjectTaskClientErrorCode;
  readonly status: number | undefined;
  /** On `task_revision_conflict`, the server's current task. */
  readonly task: ProjectTask | undefined;

  constructor(code: ProjectTaskClientErrorCode, options: { status?: number; task?: ProjectTask } = {}) {
    super(PROJECT_TASK_CLIENT_MESSAGES[code]);
    this.name = "ProjectTaskClientError";
    this.code = code;
    this.status = options.status;
    this.task = options.task;
  }
}

export type ProjectTaskFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface ProjectTaskList { tasks: ProjectTask[]; nextCursor: string | null }

export interface ProjectTaskClient {
  listTasks(projectSlug: string, query?: ListTasksQuery): Promise<ProjectTaskList>;
  getTask(projectSlug: string, taskId: string): Promise<ProjectTask>;
  createTask(projectSlug: string, body: CreateTaskBody): Promise<ProjectTask>;
  updateTask(projectSlug: string, taskId: string, body: UpdateTaskBody): Promise<ProjectTask>;
  moveTask(projectSlug: string, taskId: string, body: MoveTaskBody): Promise<ProjectTask>;
  listComments(projectSlug: string, taskId: string): Promise<{ comments: TaskComment[]; nextCursor: string | null }>;
  createComment(projectSlug: string, taskId: string, body: { body: string }): Promise<TaskComment>;
  listActivity(projectSlug: string, taskId: string): Promise<{ activity: TaskActivity[]; nextCursor: string | null }>;
  startTask(projectSlug: string, taskId: string, body: StartTaskBody): Promise<{ task: ProjectTask; session: TaskSession }>;
}

export interface ProjectSummary { id: string; slug: string; name: string }

/** Lists the owner's projects, used to turn a session's `proj_…` id into its slug. */
export interface ProjectDirectory {
  listProjects(): Promise<ProjectSummary[]>;
}

export interface ProjectTaskHttpClientOptions {
  baseUrl: string;
  fetch?: ProjectTaskFetch;
  /** Authentication headers for each request; a throw means no usable credential. */
  headers: () => Record<string, string>;
  timeoutMs?: number;
  /** Start work creates worktrees and sessions, so it gets a longer deadline. */
  startTimeoutMs?: number;
}

/** Matches the gateway's project registry slugs. */
export const PROJECT_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** Display keys such as `MOS-42`; case-insensitive on input. */
const TASK_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9]{1,9}-[1-9][0-9]{0,8}$/;
// 500 tasks of the contract's largest size fit well inside this bound.
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_START_TIMEOUT_MS = 30_000;

const ProjectListResponseSchema = z.object({
  projects: z.array(z.object({ id: ProjectIdSchema, slug: z.string().regex(PROJECT_SLUG_PATTERN), name: z.string().max(200) })).max(5_000),
});

export function isTaskKey(value: string): boolean {
  return TASK_KEY_PATTERN.test(value);
}

export function newTaskClientRequestId(): string {
  return `req_${globalThis.crypto.randomUUID()}`;
}

function invalid(): ProjectTaskClientError {
  return new ProjectTaskClientError("invalid_request");
}

function parseOrInvalid<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw invalid();
  return parsed.data;
}

function slugPath(projectSlug: string): string {
  if (!PROJECT_SLUG_PATTERN.test(projectSlug)) throw invalid();
  return projectTasksPath(projectSlug);
}

function taskPath(projectSlug: string, taskId: string): string {
  if (!TaskIdSchema.safeParse(taskId).success) throw invalid();
  return `${slugPath(projectSlug)}/${taskId}`;
}

async function readBounded(response: Response): Promise<unknown> {
  if (!response.body) throw new ProjectTaskClientError("invalid_response", { status: response.status });
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new ProjectTaskClientError("invalid_response", { status: response.status });
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
    if (size > MAX_RESPONSE_BYTES) {
      await response.body.cancel().catch((error: unknown) => {
        console.warn("[project-task-client] response cleanup failed", error instanceof Error ? error.name : "unknown_error");
      });
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

function isTimeout(error: unknown): boolean {
  return error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
}

export function createProjectTaskHttpClient(options: ProjectTaskHttpClientOptions): ProjectTaskClient & ProjectDirectory {
  const fetcher = options.fetch ?? fetch;
  const baseUrl = options.baseUrl.replace(/\/+$/, "");

  async function request<T>(
    method: "GET" | "POST" | "PATCH",
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
    timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  ): Promise<T> {
    let headers: Headers;
    try {
      headers = new Headers(options.headers());
    } catch (error: unknown) {
      console.warn("[project-task-client] credentials unavailable", error instanceof Error ? error.name : "unknown_error");
      throw new ProjectTaskClientError("unauthorized");
    }
    if (body !== undefined) headers.set("content-type", "application/json");
    let response: Response;
    try {
      response = await fetcher(`${baseUrl}${path}`, {
        method, headers, redirect: "error", signal: AbortSignal.timeout(timeoutMs),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (error: unknown) {
      if (isTimeout(error)) throw new ProjectTaskClientError("timeout");
      console.warn("[project-task-client] request failed", error instanceof Error ? error.name : "unknown_error");
      throw new ProjectTaskClientError("unavailable");
    }
    let payload: unknown;
    try {
      payload = await readBounded(response);
    } catch (error: unknown) {
      if (error instanceof ProjectTaskClientError) throw error;
      if (isTimeout(error)) throw new ProjectTaskClientError("timeout");
      console.warn("[project-task-client] response unreadable", error instanceof Error ? error.name : "unknown_error");
      throw new ProjectTaskClientError("unavailable", { status: response.status });
    }
    if (!response.ok) {
      const failure = ProjectTaskErrorSchema.safeParse(payload);
      if (failure.success) {
        throw new ProjectTaskClientError(failure.data.error.code, {
          status: response.status, ...(failure.data.task ? { task: failure.data.task } : {}),
        });
      }
      const code = response.status === 401 || response.status === 403 ? "unauthorized" : "unavailable";
      throw new ProjectTaskClientError(code, { status: response.status });
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new ProjectTaskClientError("invalid_response", { status: response.status });
    return parsed.data;
  }

  return {
    async listTasks(projectSlug, query = {}) {
      const path = slugPath(projectSlug);
      parseOrInvalid(ListTasksQuerySchema, query);
      const search = new URLSearchParams();
      for (const key of ["status", "assignee", "label", "q", "cursor", "limit", "includeArchived"] as const) {
        const value = query[key];
        if (value !== undefined) search.set(key, String(value));
      }
      const suffix = search.size > 0 ? `?${search.toString()}` : "";
      return request("GET", `${path}${suffix}`, ListTasksResponseSchema);
    },
    async getTask(projectSlug, taskId) {
      return (await request("GET", taskPath(projectSlug, taskId), TaskResponseSchema)).task;
    },
    async createTask(projectSlug, body) {
      const path = slugPath(projectSlug);
      return (await request("POST", path, TaskResponseSchema, parseOrInvalid(CreateTaskBodySchema, body))).task;
    },
    async updateTask(projectSlug, taskId, body) {
      const path = taskPath(projectSlug, taskId);
      return (await request("PATCH", path, TaskResponseSchema, parseOrInvalid(UpdateTaskBodySchema, body))).task;
    },
    async moveTask(projectSlug, taskId, body) {
      const path = `${taskPath(projectSlug, taskId)}/move`;
      return (await request("POST", path, TaskResponseSchema, parseOrInvalid(MoveTaskBodySchema, body))).task;
    },
    async listComments(projectSlug, taskId) {
      return request("GET", `${taskPath(projectSlug, taskId)}/comments`, ListCommentsResponseSchema);
    },
    async createComment(projectSlug, taskId, body) {
      const path = `${taskPath(projectSlug, taskId)}/comments`;
      return (await request("POST", path, CommentResponseSchema, parseOrInvalid(CreateCommentBodySchema, body))).comment;
    },
    async listActivity(projectSlug, taskId) {
      return request("GET", `${taskPath(projectSlug, taskId)}/activity`, ListActivityResponseSchema);
    },
    async startTask(projectSlug, taskId, body) {
      const path = `${taskPath(projectSlug, taskId)}/start`;
      return request("POST", path, StartTaskResponseSchema, parseOrInvalid(StartTaskBodySchema, body),
        options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS);
    },
    async listProjects() {
      return (await request("GET", "/api/workspace/projects?visibility=all", ProjectListResponseSchema)).projects;
    },
  };
}

/** A `task_…` id as given, or a display key such as `MOS-42` resolved through search. */
export async function resolveTaskId(client: Pick<ProjectTaskClient, "listTasks">, projectSlug: string, ref: string): Promise<string> {
  if (TaskIdSchema.safeParse(ref).success) return ref;
  if (!isTaskKey(ref)) throw invalid();
  const key = ref.toUpperCase();
  const { tasks } = await client.listTasks(projectSlug, { q: key, limit: 50, includeArchived: "true" });
  const match = tasks.find((task) => task.key.toUpperCase() === key);
  if (!match) throw new ProjectTaskClientError("task_not_found");
  return match.id;
}

export async function resolveProjectSlug(directory: ProjectDirectory, projectId: string): Promise<string> {
  if (!ProjectIdSchema.safeParse(projectId).success) throw invalid();
  const project = (await directory.listProjects()).find((candidate) => candidate.id === projectId);
  if (!project) throw new ProjectTaskClientError("project_not_found");
  return project.slug;
}

/** The project an agent session belongs to; its tools and CLI calls stay inside it. */
export interface ProjectTaskSession {
  projectId: string;
  projectSlug: string;
  /** The session's own task, the default for task arguments. */
  taskId?: string;
}

export function projectMatchesSession(session: Pick<ProjectTaskSession, "projectId" | "projectSlug">, project: string): boolean {
  return project === session.projectSlug || project === session.projectId;
}
