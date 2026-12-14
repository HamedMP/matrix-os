import { z } from "zod/v4";
import {
  AttachableSessionsResponseSchema, BoardMembersResponseSchema, BoardSettingsResponseSchema, CommentResponseSchema,
  ListActivityResponseSchema, ListCommentsResponseSchema, ListTasksResponseSchema, ProjectTaskErrorSchema, StartTaskResponseSchema,
  TASK_LIMITS, TaskGitResponseSchema, TaskIdSchema, TaskPullRequestResponseSchema, TaskResponseSchema, TaskSessionRefSchema, projectBoardPath, projectTasksPath,
  type ProjectTaskErrorCode,
} from "@matrix-os/contracts/project-tasks";
import {
  GENERIC_BOARD_ERROR, PROJECT_BOARD_EVENT_TYPES, ProjectBoardRequestError, TaskAgentWorkingError, TaskConflictError,
  type ProjectBoardClient, type ProjectBoardEvent, type ProjectBoardEventType, type ProjectBoardTaskEvent,
} from "./client.js";
import type { ProjectTask } from "./types.js";

export interface HttpProjectBoardClientOptions {
  /** The gateway base, as `getGatewayUrl()` returns it (origin plus any `/vm/<handle>` prefix). */
  gatewayUrl: string;
  projectSlug: string;
  fetch?: typeof globalThis.fetch;
}

const PROJECT_SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Whether a project slug can address the board routes; `createHttpProjectBoardClient` throws otherwise. */
export function isProjectBoardSlug(slug: string): boolean {
  return PROJECT_SLUG.test(slug);
}
const REQUEST_TIMEOUT_MS = 10_000;
/** Start work can create a worktree and a terminal tab before it answers. */
const START_TIMEOUT_MS = 60_000;
/** Failed starts remembered for retry; the oldest is forgotten past this. */
const MAX_PENDING_STARTS = 100;
/** 500 tasks with full descriptions stay under this; anything larger is refused. */
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const LIST_PAGE_SIZE = TASK_LIMITS.listMax;
const ACTIVE_LIST_PAGES = Math.ceil(TASK_LIMITS.tasksPerProject / LIST_PAGE_SIZE);
/** Archived history is a bounded extra: it keeps this many archived tasks at most. */
const MAX_ARCHIVED_TASKS = 1_000;
/**
 * The archive walk reads the combined listing (oldest first), so active rows
 * share its pages. Active tasks are capped at `tasksPerProject`, so this many
 * pages always reach `MAX_ARCHIVED_TASKS` archived tasks when they exist.
 */
const ARCHIVE_LIST_PAGES = Math.ceil((TASK_LIMITS.tasksPerProject + MAX_ARCHIVED_TASKS) / LIST_PAGE_SIZE);
/** Comments and activity follow `nextCursor` this many pages at most. */
const MAX_DETAIL_PAGES = 20;

const POLL_MS = 2_000;
const POLL_BACKOFF_MS = 10_000;
/** Chat and terminal agent status changes publish no task events; resync shown statuses this often while subscribed. */
const STATUS_RESYNC_MS = 20_000;
const EVENTS_PAGE_SIZE = 100;
/** The first poll skips the existing backlog; it walks this many pages at most. */
const MAX_BASELINE_PAGES = 50;
/** A later poll catches up this many pages before waiting for the next tick. */
const MAX_CATCH_UP_PAGES = 10;
const MAX_LISTENERS = 32;

/** Local copy for server error codes. Server messages are never shown. */
const ERROR_COPY: Partial<Record<ProjectTaskErrorCode, string>> = {
  project_not_found: "This project is no longer available.",
  task_not_found: "That task no longer exists.",
  comment_not_found: "That comment no longer exists.",
  task_limit_reached: "This board is full.",
  task_relation_invalid: "Those tasks can't be linked that way.",
  task_forbidden: "You can't change this task.",
  task_session_unavailable: "That chat or terminal isn't available.",
};

const WorkspaceEventsResponseSchema = z.object({
  events: z.array(z.object({
    id: z.string().regex(/^evt_[A-Za-z0-9_-]{1,128}$/),
    type: z.string().min(1).max(100),
    scope: z.object({ taskId: z.string().max(140).optional() }),
    payload: z.record(z.string(), z.unknown()),
  })).max(EVENTS_PAGE_SIZE),
  nextCursor: z.string().max(140).nullable(),
});

const OkResponseSchema = z.object({ ok: z.literal(true) });

const BOARD_EVENT_TYPES: readonly string[] = PROJECT_BOARD_EVENT_TYPES;

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function taskPath(base: string, taskId: string, suffix = ""): string {
  if (!TaskIdSchema.safeParse(taskId).success) throw new ProjectBoardRequestError("That task no longer exists.", "task_not_found");
  return `${base}/${encodeURIComponent(taskId)}${suffix}`;
}

interface RequestOptions<T> {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  query?: Record<string, string | undefined>;
  body?: unknown;
  schema: z.ZodType<T>;
  timeoutMs?: number;
}

/** `req_<id>`, as the contract's `clientRequestId` requires. */
function newRequestId(): string {
  const id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `req_${id.replace(/[^A-Za-z0-9_-]/g, "")}`;
}

/**
 * `ProjectBoardClient` over the gateway's `/api/projects/:slug/{tasks,board}`
 * routes. Every response is checked against the spec 2699 contract; failures
 * surface as `ProjectBoardRequestError` with local copy. Change signals come
 * from polling `/api/workspace/events` while anyone is subscribed.
 */
export function createHttpProjectBoardClient(options: HttpProjectBoardClientOptions): ProjectBoardClient {
  if (!isProjectBoardSlug(options.projectSlug)) throw new TypeError("invalid project slug");
  // Every call below passes `signal: AbortSignal.timeout(...)`.
  const fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
  const gateway = options.gatewayUrl.replace(/\/+$/, "");
  const slug = options.projectSlug;
  const tasks = projectTasksPath(slug);

  // A start that failed (often a timeout after the gateway already made the tab) keeps its
  // request id, so the user's retry of the same start resumes it instead of making another.
  const pendingStarts = new Map<string, string>();

  async function request<T>(path: string, { method = "GET", query, body, schema, timeoutMs = REQUEST_TIMEOUT_MS }: RequestOptions<T>): Promise<T> {
    const url = new URL(`${gateway}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined) url.searchParams.set(key, value);
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    let response: Response;
    try {
      response = await fetcher(url.toString(), {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error: unknown) {
      console.warn("[project-board] request failed", method, errorName(error));
      throw new ProjectBoardRequestError();
    }
    const payload = await readJson(response);
    if (!response.ok) throw mapFailure(response.status, payload);
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      console.warn("[project-board] response did not match the contract", method, response.status);
      throw new ProjectBoardRequestError();
    }
    return parsed.data;
  }

  async function readJson(response: Response): Promise<unknown> {
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > MAX_RESPONSE_BYTES) return undefined;
    try {
      const text = await response.text();
      return text.length > MAX_RESPONSE_BYTES || text === "" ? undefined : JSON.parse(text) as unknown;
    } catch (error: unknown) {
      console.warn("[project-board] response body could not be read", response.status, errorName(error));
      return undefined;
    }
  }

  function mapFailure(status: number, payload: unknown): Error {
    const parsed = ProjectTaskErrorSchema.safeParse(payload);
    const code = parsed.success ? parsed.data.error.code : undefined;
    console.warn("[project-board] request rejected", status, code ?? "unknown");
    if (code === "task_revision_conflict" && parsed.success && parsed.data.task) return new TaskConflictError(parsed.data.task);
    if (code === "task_agent_working") return new TaskAgentWorkingError();
    return new ProjectBoardRequestError((code && ERROR_COPY[code]) ?? GENERIC_BOARD_ERROR, code);
  }

  /** Follows `nextCursor` through a paged list, keeping items that pass `keep`, up to `maxItems` or `maxPages`. */
  async function collect<T>(
    load: (cursor: string | undefined) => Promise<{ items: readonly T[]; nextCursor: string | null }>,
    maxPages: number, maxItems = Number.POSITIVE_INFINITY, keep: (item: T) => boolean = () => true,
  ): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < maxPages && items.length < maxItems; page += 1) {
      const result = await load(cursor);
      items.push(...result.items.filter(keep));
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    return items.slice(0, maxItems);
  }

  // -------------------------------------------------------------------------
  // Change signals.

  const listeners: Array<(event: ProjectBoardEvent) => void> = [];
  let cursor: string | undefined;
  let baselineDone = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let lastResync = 0;

  function schedule(delayMs: number): void {
    if (timer !== null || listeners.length === 0) return;
    timer = setTimeout(() => {
      timer = null;
      void poll();
    }, delayMs);
  }

  async function poll(): Promise<void> {
    if (inFlight || listeners.length === 0) return;
    inFlight = true;
    let delay = POLL_MS;
    try {
      const result = await readEvents(baselineDone ? MAX_CATCH_UP_PAGES : MAX_BASELINE_PAGES);
      cursor = result.cursor;
      if (baselineDone) {
        const due = Date.now() - lastResync >= STATUS_RESYNC_MS;
        if (due) lastResync = Date.now();
        emit(due && result.events.length === 0 ? [{ type: "board.resync" }] : result.events);
      } else {
        lastResync = Date.now();
        // Subscribers loaded before the cursor was set; anything that changed in
        // between was skipped with the backlog, so ask them to refetch once.
        baselineDone = true;
        emit([{ type: "board.resync" }]);
      }
    } catch (error: unknown) {
      console.warn("[project-board] change poll failed", errorName(error));
      delay = POLL_BACKOFF_MS;
    } finally {
      inFlight = false;
    }
    schedule(delay);
  }

  /** Reads from the shared cursor without moving it; `poll` commits the returned cursor only when every page succeeded. */
  async function readEvents(maxPages: number): Promise<{ events: ProjectBoardEvent[]; cursor: string | undefined }> {
    const found: ProjectBoardTaskEvent[] = [];
    let next = cursor;
    for (let page = 0; page < maxPages; page += 1) {
      const result = await request("/api/workspace/events", {
        query: { projectSlug: slug, cursor: next, limit: String(EVENTS_PAGE_SIZE) }, schema: WorkspaceEventsResponseSchema,
      });
      for (const event of result.events) {
        const taskId = event.scope.taskId;
        if (!BOARD_EVENT_TYPES.includes(event.type) || !taskId || !TaskIdSchema.safeParse(taskId).success) continue;
        const revision = typeof event.payload.revision === "number" && Number.isInteger(event.payload.revision) ? event.payload.revision : 0;
        found.push({ type: event.type as ProjectBoardEventType, taskId, revision });
      }
      const last = result.events.at(-1);
      if (last) next = last.id;
      if (!result.nextCursor || !last) break;
    }
    // One signal per task per poll, at its latest position: listeners refetch, so repeats only cost requests.
    const latest = new Map<string, number>();
    found.forEach((event, index) => latest.set(event.taskId, index));
    return { events: found.filter((event, index) => latest.get(event.taskId) === index), cursor: next };
  }

  function emit(events: readonly ProjectBoardEvent[]): void {
    for (const event of events) {
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch (error: unknown) {
          console.warn("[project-board] change listener failed", errorName(error));
        }
      }
    }
  }

  return {
    async listTasks(listOptions = {}) {
      const walk = (includeArchived: boolean, maxPages: number, maxItems?: number, keep?: (task: ProjectTask) => boolean) => collect(async (pageCursor) => {
        const page = await request(tasks, {
          query: { limit: String(LIST_PAGE_SIZE), includeArchived: includeArchived ? "true" : "false", cursor: pageCursor },
          schema: ListTasksResponseSchema,
        });
        return { items: page.tasks, nextCursor: page.nextCursor };
      }, maxPages, maxItems, keep);
      // The server's task cap counts active tasks only, so they get their own
      // walk: archived history, listed oldest first, cannot crowd them out.
      const active = (await walk(false, ACTIVE_LIST_PAGES)).slice(0, TASK_LIMITS.tasksPerProject);
      if (!listOptions.includeArchived) return active;
      const seen = new Set(active.map((task) => task.id));
      // Only archived rows count toward the archive allowance, so older active
      // rows on the same pages cannot hide newer archived tasks.
      const archived = await walk(true, ARCHIVE_LIST_PAGES, MAX_ARCHIVED_TASKS, (task) => task.archivedAt !== null && !seen.has(task.id));
      return [...active, ...archived].sort((left, right) => left.number - right.number);
    },

    async getTask(taskId) {
      return (await request(taskPath(tasks, taskId), { schema: TaskResponseSchema })).task;
    },

    async findTaskByChat(chatId) {
      const page = await request(`${tasks}?${new URLSearchParams({ chatId, limit: "1" })}`, { schema: ListTasksResponseSchema });
      return page.tasks.find((task) => task.chatId === chatId) ?? null;
    },

    async createTask(input) {
      return (await request(tasks, { method: "POST", body: input, schema: TaskResponseSchema })).task;
    },

    async updateTask(taskId, baseRevision, input) {
      return (await request(taskPath(tasks, taskId), { method: "PATCH", body: { baseRevision, ...input }, schema: TaskResponseSchema })).task;
    },

    async moveTask(taskId, input) {
      return (await request(taskPath(tasks, taskId, "/move"), { method: "POST", body: input, schema: TaskResponseSchema })).task;
    },

    async archiveTask(taskId, archived) {
      const suffix = archived ? "/archive" : "/unarchive";
      return (await request(taskPath(tasks, taskId, suffix), { method: "POST", body: {}, schema: TaskResponseSchema })).task;
    },

    async deleteTask(taskId) {
      await request(taskPath(tasks, taskId), { method: "DELETE", body: {}, schema: OkResponseSchema });
    },

    async listComments(taskId) {
      const path = taskPath(tasks, taskId, "/comments");
      return collect(async (pageCursor) => {
        const page = await request(path, { query: { cursor: pageCursor }, schema: ListCommentsResponseSchema });
        return { items: page.comments, nextCursor: page.nextCursor };
      }, MAX_DETAIL_PAGES);
    },

    async addComment(taskId, body) {
      return (await request(taskPath(tasks, taskId, "/comments"), { method: "POST", body: { body }, schema: CommentResponseSchema })).comment;
    },

    async listActivity(taskId) {
      const path = taskPath(tasks, taskId, "/activity");
      return collect(async (after) => {
        const page = await request(path, { query: { after }, schema: ListActivityResponseSchema });
        return { items: page.activity, nextCursor: page.nextCursor };
      }, MAX_DETAIL_PAGES);
    },

    async startWork(taskId, input) {
      const path = taskPath(tasks, taskId, "/start");
      const key = JSON.stringify([taskId, input.kind, input.harness ?? null, input.worktree ?? null, input.message ?? null]);
      const clientRequestId = pendingStarts.get(key) ?? newRequestId();
      pendingStarts.delete(key);
      if (pendingStarts.size >= MAX_PENDING_STARTS) pendingStarts.delete(pendingStarts.keys().next().value!);
      pendingStarts.set(key, clientRequestId);
      const started = await request(path, { method: "POST", body: { ...input, clientRequestId }, schema: StartTaskResponseSchema, timeoutMs: START_TIMEOUT_MS });
      if (pendingStarts.get(key) === clientRequestId) pendingStarts.delete(key);
      return started;
    },

    async listAttachableSessions() {
      return (await request(projectBoardPath(slug, "attachable-sessions"), { schema: AttachableSessionsResponseSchema })).sessions;
    },

    async attachSession(taskId, session) {
      const { task } = await request(taskPath(tasks, taskId, "/sessions"), { method: "POST", body: { ref: session.ref }, schema: TaskResponseSchema });
      const attached = task.sessions.find((candidate) => candidate.ref === session.ref);
      if (!attached) throw new ProjectBoardRequestError("That terminal isn't available.", "task_session_unavailable");
      return attached;
    },

    async detachSession(taskId, ref): Promise<ProjectTask> {
      if (!TaskSessionRefSchema.safeParse(ref).success) throw new ProjectBoardRequestError("That chat or terminal isn't available.", "task_session_unavailable");
      const path = taskPath(tasks, taskId, `/sessions/${encodeURIComponent(ref)}`);
      return (await request(path, { method: "DELETE", body: {}, schema: TaskResponseSchema })).task;
    },

    async getGitSummary(taskId) {
      return (await request(taskPath(tasks, taskId, "/git"), { schema: TaskGitResponseSchema })).git;
    },

    async createPullRequest(taskId) {
      const { task, git } = await request(taskPath(tasks, taskId, "/pull-request"), { method: "POST", body: {}, schema: TaskPullRequestResponseSchema });
      // A rejected push or an unavailable `gh` still answers 200, with no pull request: that is a failure to the person.
      if (!git.pullRequest) throw new ProjectBoardRequestError();
      return task;
    },

    async listMembers() {
      return (await request(projectBoardPath(slug, "members"), { schema: BoardMembersResponseSchema })).members;
    },

    async getSettings() {
      return (await request(projectBoardPath(slug, "settings"), { schema: BoardSettingsResponseSchema })).settings;
    },

    async updateSettings(input) {
      return (await request(projectBoardPath(slug, "settings"), { method: "PUT", body: input, schema: BoardSettingsResponseSchema })).settings;
    },

    subscribe(listener) {
      if (listeners.length >= MAX_LISTENERS) {
        listeners.shift();
        console.warn("[project-board] too many change listeners; dropped the oldest");
      }
      listeners.push(listener);
      if (!inFlight) schedule(baselineDone ? POLL_MS : 0);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
        if (listeners.length === 0 && timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      };
    },
  };
}
