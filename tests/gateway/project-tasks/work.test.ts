import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Kysely } from "kysely";
import { Hono } from "hono";
import {
  AttachableSessionsResponseSchema, ProjectTaskErrorSchema, StartTaskResponseSchema, TaskGitResponseSchema, TaskPullRequestResponseSchema,
  TaskResponseSchema, type ProjectTask, type TaskAgentStatus, type TaskPullRequest,
} from "@matrix-os/contracts/project-tasks";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { bootstrapProjectTaskDatabase, type ProjectTaskDatabase } from "../../../packages/gateway/src/project-tasks/database.js";
import { ProjectTaskRepository } from "../../../packages/gateway/src/project-tasks/repository.js";
import { ProjectTaskCommentRepository } from "../../../packages/gateway/src/project-tasks/comments.js";
import { ProjectTaskService } from "../../../packages/gateway/src/project-tasks/service.js";
import { ProjectTaskSessionRepository } from "../../../packages/gateway/src/project-tasks/sessions.js";
import { ProjectTaskWork, taskBranchName } from "../../../packages/gateway/src/project-tasks/work.js";
import { PullRequestCache } from "../../../packages/gateway/src/project-tasks/pr-cache.js";
import { createProjectTaskRoutes } from "../../../packages/gateway/src/project-tasks/routes.js";
import type { PullRequestLookup, TaskSessionPorts } from "../../../packages/gateway/src/project-tasks/session-ports.js";
import { ProjectFenceError } from "../../../packages/gateway/src/collaboration/project-fence.js";

const OWNER = { type: "user" as const, id: "user_owner" };
const PROJECT = { id: "proj_demo", slug: "board-demo", defaultBranch: "main" as string | undefined };
const WS = `tws_${"a".repeat(32)}`;
const SELECTION = { instanceId: "claude", model: "claude-opus-5" };

/** In-memory ports that record what start work asked of each subsystem. */
function fakePorts() {
  const state = {
    git: true,
    worktreePerTask: undefined as boolean | undefined,
    worktrees: new Map<string, { id: string; path: string; branch: string }>(),
    bound: new Map<string, string>(),
    rootUnavailable: false,
    tabs: new Map<string, { workspaceId: string; tabId: string; name: string; cwd: string; env: Record<string, string> }>(),
    turns: [] as Array<{ chatId: string; clientRequestId: string; text: string }>,
    /** The remote's default branch (origin/HEAD), and the bases each step asked for. */
    remoteDefault: null as string | null,
    bases: [] as Array<{ step: string; base: string | undefined }>,
    statuses: {} as Record<string, TaskAgentStatus>,
    pr: { status: "ok", pullRequest: null } as PullRequestLookup,
    prCalls: 0,
    opened: [] as Array<{ branch: string; title: string }>,
    failTabCreate: 0,
    failLinkOnce: false,
    /** When set, `find` reads its answer at call time and returns it only once the gate opens. */
    findGate: null as Promise<void> | null,
  };
  const ports: TaskSessionPorts = {
    projectRoot: { resolve: async () => (state.rootUnavailable ? null : { path: "/home/owner/projects/board-demo/repo", git: state.git }) },
    worktrees: {
      async ensure({ branch, baseRef }) {
        state.bases.push({ step: "worktree", base: baseRef });
        const id = `wt_${Buffer.from(branch).toString("hex").slice(0, 16)}`;
        const record = state.worktrees.get(id) ?? { id, path: `/home/owner/worktrees/board-demo/${id}`, branch };
        state.worktrees.set(id, record);
        return record;
      },
      async get({ worktreeId }) { return state.worktrees.get(worktreeId) ?? null; },
    },
    git: {
      async summary({ defaultBranch }) {
        state.bases.push({ step: "summary", base: defaultBranch });
        return { branch: null, dirty: true, ahead: 2, behind: 1, changedFiles: 3 };
      },
      async defaultBranch() { return state.remoteDefault; },
    },
    chats: {
      async create() { throw new Error("board tasks get their chat from the chat store"); },
      async transaction() { throw new Error("not used"); },
      async bindWorktree(_owner, chatId, input) { state.bound.set(chatId, input.worktreeId); },
      async clearWorktree(_owner, chatId) { state.bound.delete(chatId); },
      async revision() { return 0; },
      async admitFirstTurn(input) { state.turns.push(input); },
      async statuses(_owner, ids) { return Object.fromEntries(ids.filter((id) => state.statuses[id]).map((id) => [id, state.statuses[id]!])); },
    },
    terminals: {
      async ensureWorkspace() { return { workspaceId: WS }; },
      async createTab(input) {
        if (state.failTabCreate > 0) { state.failTabCreate -= 1; throw new Error("terminal runtime down"); }
        state.tabs.set(input.tabId, { ...input, env: { ...input.env } });
        return { tabId: input.tabId };
      },
      async listForProject() { return [...state.tabs.values()].map(({ workspaceId, tabId, name }) => ({ workspaceId, tabId, name })); },
      async existingRefs() { return [...state.tabs.values()].map(({ workspaceId, tabId }) => `term.${workspaceId}.${tabId}`); },
      async statuses() { return { ...state.statuses }; },
    },
    pullRequests: {
      async find() {
        state.prCalls += 1;
        const answer = state.pr;
        if (state.findGate) await state.findGate;
        return answer;
      },
      async open(input) {
        state.opened.push({ branch: input.branch, title: input.title });
        state.bases.push({ step: "pr", base: input.baseBranch });
        return state.pr;
      },
    },
  };
  return { state, ports };
}

describe("project task start work, sessions and pull requests", () => {
  let db: Kysely<ProjectTaskDatabase>;
  let app: Hono;
  let fake: ReturnType<typeof fakePorts>;
  let sessions: ProjectTaskSessionRepository;
  let work: ProjectTaskWork;
  let clock = 0;
  let fenceClosed = false;
  const fenced: string[] = [];

  async function build() {
    db = new Kysely<ProjectTaskDatabase>({ dialect: (await createTestPGlite()).dialect });
    await bootstrapProjectTaskDatabase(db);
    fake = fakePorts();
    sessions = new ProjectTaskSessionRepository(db);
    const realLink = sessions.link.bind(sessions);
    sessions.link = async (...args) => {
      if (fake.state.failLinkOnce) { fake.state.failLinkOnce = false; throw new Error("connection reset"); }
      return realLink(...args);
    };
    const tasks = new ProjectTaskService({
      repository: new ProjectTaskRepository(db),
      comments: new ProjectTaskCommentRepository(db),
      members: async () => [],
      projects: { getProject: async (slug: string) => (slug === PROJECT.slug
        ? { ok: true as const, project: { ...PROJECT, worktreePerTask: fake.state.worktreePerTask, name: "Board demo", kind: "github" } as never }
        : { ok: false as const, status: 404, error: { code: "not_found", message: "Project was not found" } }),
        getProjectById: async () => ({ ok: true as const, project: { ...PROJECT, worktreePerTask: fake.state.worktreePerTask, name: "Board demo", kind: "github" } as never }) },
      legacyTasks: { listTasks: async () => ({ ok: true as const, tasks: [], nextCursor: null }) },
      publish: async () => {},
      sessions,
      agentStatus: { terminals: fake.ports.terminals },
    });
    clock = 1_000_000;
    work = new ProjectTaskWork({ tasks, sessions, ports: fake.ports, cache: new PullRequestCache(500, 60_000, () => clock), now: () => new Date(clock) });
    app = new Hono();
    fenceClosed = false;
    fenced.length = 0;
    app.route("/", createProjectTaskRoutes({
      service: tasks, work, getOwnerScope: () => OWNER, getPrincipal: () => ({ userId: OWNER.id, source: "jwt" }) as never,
      projectOperationAdmission: {
        async withLegacyAdmission(input, operation) {
          if (fenceClosed) { fenced.push(input.projectId); throw new ProjectFenceError("fenced"); }
          return operation();
        },
      },
    }));
  }

  function call(method: string, path: string, body?: unknown) {
    return app.request(`/api/projects/${PROJECT.slug}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  }

  async function create(title: string, extra: Record<string, unknown> = {}): Promise<ProjectTask> {
    const response = await call("POST", "/tasks", { title, clientRequestId: `req_${title.replace(/\W/g, "_")}`, ...extra });
    return TaskResponseSchema.parse(await response.json()).task;
  }

  async function start(task: ProjectTask, body: Record<string, unknown>) {
    const response = await call("POST", `/tasks/${task.id}/start`, body);
    return { status: response.status, body: await response.json() as unknown };
  }

  /** The chat store gives every task its chat; here the link is written directly. */
  async function withChat(task: ProjectTask, chatId = `chat_${task.number}`): Promise<ProjectTask> {
    await db.updateTable("project_tasks").set({ chat_id: chatId }).where("id", "=", task.id).execute();
    return get(task);
  }

  async function get(task: ProjectTask): Promise<ProjectTask> {
    return TaskResponseSchema.parse(await (await call("GET", `/tasks/${task.id}`)).json()).task;
  }

  async function activity(task: ProjectTask): Promise<Array<{ kind: string; actor: string; summary: string }>> {
    return ((await (await call("GET", `/tasks/${task.id}/activity`)).json()) as { activity: Array<{ kind: string; actor: string; summary: string }> }).activity;
  }

  beforeEach(async () => { await build(); });
  afterEach(async () => { await db.destroy(); });

  it("builds a bounded, safe branch name from the key and title", () => {
    expect(taskBranchName("BD-7", "Fix: the login  bug!")).toBe("task/bd-7-fix-the-login-bug");
    const long = taskBranchName("BD-7", "x".repeat(200));
    expect(long.length).toBeLessThanOrEqual(60);
    expect(taskBranchName("BD-7", "日本語")).toBe("task/bd-7");
  });

  it("starts the task's own chat in a new worktree, moves the card and returns the first message without a selection", async () => {
    const task = await withChat(await create("Fix login", { status: "todo", description: "Users get logged out." }));
    const result = await start(task, { kind: "chat", message: "Start with the cookie code.", clientRequestId: "req_start1" });
    expect(result.status).toBe(201);
    const body = StartTaskResponseSchema.parse(result.body);
    expect(body.session).toBeNull();
    expect(body.task).toMatchObject({ status: "in_progress", branch: "task/bd-1-fix-login", chatId: task.chatId, sessions: [] });
    expect(body.task.worktreeId).toMatch(/^wt_/);
    expect(fake.state.bound.get(task.chatId!)).toBe(body.task.worktreeId);
    expect(body.firstMessage).toBe("BD-1: Fix login\n\nUsers get logged out.\n\nStart with the cookie code.");
    expect(fake.state.turns).toEqual([]);
    const log = await activity(task);
    expect(log.map((entry) => entry.kind)).toEqual(["created", "moved"]);
    expect(log.at(-1)).toMatchObject({ actor: "system:automation", summary: "To do → In progress" });
  });

  // Fault detected: the first turn named the worktree itself, so a Provider without worktrees
  // (Hermes) refused it, while the chat's saved default would have used the project folder.
  it("admits the first turn of the task's chat through the chat's saved worktree when a model is selected", async () => {
    const task = await withChat(await create("With model"));
    const body = StartTaskResponseSchema.parse((await start(task, { kind: "chat", selection: SELECTION, clientRequestId: "req_model" })).body);
    expect(body.firstMessage).toBeUndefined();
    expect(fake.state.bound.get(task.chatId!)).toBe(body.task.worktreeId);
    expect(fake.state.turns).toHaveLength(1);
    expect(fake.state.turns[0]).toMatchObject({ chatId: task.chatId, text: "BD-1: With model" });
    expect(fake.state.turns[0]).not.toHaveProperty("executionRoot");
  });

  // Fault detected: a project without a configured default branch branched from and opened PRs
  // against "main", so a repository whose default is "master" could not start work.
  it("uses the remote's default branch when the project names none", async () => {
    PROJECT.defaultBranch = undefined;
    fake.state.remoteDefault = "master";
    try {
      const task = await withChat(await create("Master repo"));
      expect((await start(task, { kind: "chat", clientRequestId: "req_master" })).status).toBe(201);
      expect((await call("GET", `/tasks/${task.id}/git`)).status).toBe(200);
      expect((await call("POST", `/tasks/${task.id}/pull-request`, {})).status).toBe(200);
      expect(fake.state.bases).toEqual([
        { step: "worktree", base: "master" }, { step: "summary", base: "master" },
        { step: "pr", base: "master" }, { step: "summary", base: "master" },
      ]);
    } finally {
      PROJECT.defaultBranch = "main";
    }
  });

  // Fault detected: a project-folder start kept the chat's old default worktree, so the first
  // turn ran in the folder and every later composer message ran in the old checkout.
  it("clears the chat's saved worktree when work starts in the project folder", async () => {
    const task = await withChat(await create("Folder now"));
    await start(task, { kind: "chat", clientRequestId: "req_wt_first" });
    expect(fake.state.bound.has(task.chatId!)).toBe(true);
    expect((await start(task, { kind: "chat", worktree: "none", clientRequestId: "req_wt_none" })).status).toBe(201);
    expect(fake.state.bound.has(task.chatId!)).toBe(false);
  });

  it("uses the project setting for board starts and direct first turns while retaining existing task branches", async () => {
    fake.state.worktreePerTask = false;
    const direct = await withChat(await create("Direct chat"));
    await work.prepareFirstTurn(OWNER, direct.chatId!);
    expect(fake.state.worktrees.size).toBe(0);
    const task = await withChat(await create("Board chat"));
    await start(task, { kind: "chat", clientRequestId: "req_board_policy" });
    expect(fake.state.worktrees.size).toBe(0);
    fake.state.worktreePerTask = true;
    await start(task, { kind: "chat", clientRequestId: "req_board_isolate" });
    const isolated = fake.state.bound.get(task.chatId!);
    expect(isolated).toBeTruthy();
    fake.state.worktreePerTask = false;
    await start(task, { kind: "chat", clientRequestId: "req_board_resume" });
    expect(fake.state.bound.get(task.chatId!)).toBe(isolated);
  });

  // Fault detected: with no checkout no lookup ran, but the empty result was stored as "no PR".
  it("keeps the stored pull request when the checkout is unavailable", async () => {
    const task = await create("Keep PR", { status: "in_progress" });
    await start(task, { kind: "terminal", clientRequestId: "req_keep_pr" });
    fake.state.pr = { status: "ok", pullRequest: { number: 4, url: "https://github.com/o/r/pull/4", state: "open", checks: "passing", review: "none" } };
    await call("GET", `/tasks/${task.id}/git`);
    expect((await get(task)).pullRequest?.number).toBe(4);
    fake.state.worktrees.clear();
    fake.state.rootUnavailable = true;
    clock += 61_000;
    expect((await call("GET", `/tasks/${task.id}/git`)).status).toBe(200);
    expect((await get(task)).pullRequest?.number).toBe(4);
  });

  it("refuses a chat start for a task the backfill has not linked to a chat yet", async () => {
    const task = await create("No chat yet");
    const result = await start(task, { kind: "chat", clientRequestId: "req_nochat" });
    expect(result.status).toBe(503);
    expect(ProjectTaskErrorSchema.parse(result.body).error.code).toBe("task_session_unavailable");
  });

  it("starts a terminal tab in the worktree with the task environment and a harness", async () => {
    const task = await create("Terminal task");
    const body = StartTaskResponseSchema.parse((await start(task, { kind: "terminal", harness: "codex", clientRequestId: "req_term" })).body);
    expect(body.session?.ref).toMatch(/^term\.tws_[a-f0-9]{32}\.tt_[a-f0-9]{32}$/);
    expect(body.session).toMatchObject({ kind: "terminal", harness: "codex", role: "main" });
    const [tab] = [...fake.state.tabs.values()];
    expect(tab?.cwd).toBe(fake.state.worktrees.get(body.task.worktreeId!)?.path);
    expect(tab?.env).toEqual({ MATRIX_TASK_ID: task.id, MATRIX_PROJECT_ID: PROJECT.id });
    expect(body.firstMessage).toBe("BD-1: Terminal task");
    expect((await start(task, { kind: "terminal", harness: "rm-rf", clientRequestId: "req_bad" })).status).toBe(400);
  });

  it("runs in the project folder for a project that is not a git repository", async () => {
    fake.state.git = false;
    const task = await create("Scratch");
    const body = StartTaskResponseSchema.parse((await start(task, { kind: "terminal", clientRequestId: "req_scratch" })).body);
    expect(body.task.worktreeId).toBeNull();
    expect(body.task.branch).toBeNull();
    expect([...fake.state.tabs.values()][0]?.cwd).toBe("/home/owner/projects/board-demo/repo");
  });

  it("resumes a terminal start that failed between steps without duplicating the worktree, tab or link", async () => {
    const task = await create("Flaky");
    fake.state.failTabCreate = 1;
    const failed = await start(task, { kind: "terminal", clientRequestId: "req_retry" });
    expect(failed.status).toBe(503);
    expect(ProjectTaskErrorSchema.parse(failed.body).error.code).toBe("task_session_unavailable");
    const afterFailure = await get(task);
    expect(afterFailure.worktreeId).toMatch(/^wt_/);
    expect(afterFailure.sessions).toEqual([]);

    fake.state.failLinkOnce = true;
    expect((await start(task, { kind: "terminal", clientRequestId: "req_retry" })).status).toBe(503);
    expect(fake.state.tabs.size).toBe(1);

    const resumed = StartTaskResponseSchema.parse((await start(task, { kind: "terminal", clientRequestId: "req_retry" })).body);
    const again = StartTaskResponseSchema.parse((await start(task, { kind: "terminal", clientRequestId: "req_retry" })).body);
    expect(again.session?.ref).toBe(resumed.session?.ref);
    expect(fake.state.tabs.size).toBe(1);
    expect(fake.state.worktrees.size).toBe(1);
    expect(again.task.worktreeId).toBe(afterFailure.worktreeId);
    expect(again.task.sessions).toHaveLength(1);
    expect((await activity(task)).filter((entry) => entry.kind === "session_started")).toHaveLength(1);
  });

  // Fault detected: a retried start whose session already landed moved the card to In progress
  // again, overruling the person who had moved it back after the first start.
  it("does not repeat the automatic move on a completed retry, but finishes it after a crash before the move", async () => {
    async function moveBack(task: ProjectTask) {
      expect((await call("POST", `/tasks/${task.id}/move`, { status: "todo" })).status).toBe(200);
    }
    const terminal = await create("Retry terminal", { status: "todo" });
    await start(terminal, { kind: "terminal", clientRequestId: "req_term_move" });
    expect((await get(terminal)).status).toBe("in_progress");
    await moveBack(terminal);
    expect((await start(terminal, { kind: "terminal", clientRequestId: "req_term_move" })).status).toBe(201);
    expect((await get(terminal)).status).toBe("todo");

    const chat = await withChat(await create("Retry chat", { status: "todo" }));
    await start(chat, { kind: "chat", clientRequestId: "req_chat_move" });
    await moveBack(chat);
    expect((await start(chat, { kind: "chat", clientRequestId: "req_chat_move" })).status).toBe(201);
    expect((await get(chat)).status).toBe("todo");
    // A new start is a new request and moves the card again.
    await start(chat, { kind: "chat", clientRequestId: "req_chat_move_2" });
    expect((await get(chat)).status).toBe("in_progress");

    const crashed = await create("Crash before move", { status: "todo" });
    const realAdvance = sessions.advance.bind(sessions);
    sessions.advance = async () => { throw new Error("connection reset"); };
    expect((await start(crashed, { kind: "terminal", clientRequestId: "req_crash_move" })).status).toBe(503);
    sessions.advance = realAdvance;
    expect((await get(crashed)).status).toBe("todo");
    expect((await start(crashed, { kind: "terminal", clientRequestId: "req_crash_move" })).status).toBe(201);
    expect((await get(crashed)).status).toBe("in_progress");
  });

  it("attaches up to 16 terminals in the same worktree", async () => {
    const task = await create("Busy");
    const first = StartTaskResponseSchema.parse((await start(task, { kind: "terminal", clientRequestId: "req_s0" })).body);
    for (let index = 1; index < 16; index += 1) {
      expect((await start(task, { kind: "terminal", clientRequestId: `req_s${index}` })).status).toBe(201);
    }
    const full = await get(task);
    expect(full.sessions).toHaveLength(16);
    expect(full.sessions.filter((session) => session.role === "main").map((session) => session.ref)).toEqual([first.session?.ref]);
    expect(new Set([...fake.state.tabs.values()].map((tab) => tab.cwd))).toEqual(new Set([fake.state.worktrees.get(full.worktreeId!)?.path]));
    const over = await start(task, { kind: "terminal", clientRequestId: "req_s16" });
    expect(over.status).toBe(409);
    expect(ProjectTaskErrorSchema.parse(over.body).error.code).toBe("task_limit_reached");
    expect(fake.state.tabs.size).toBe(16);
  });

  it("attaches only existing, unbound terminals of this project, never chats, and detaches them", async () => {
    const a = await create("A");
    const b = await create("B");
    const started = StartTaskResponseSchema.parse((await start(a, { kind: "terminal", clientRequestId: "req_a" })).body);
    fake.state.tabs.set("tt_free", { workspaceId: WS, tabId: "tt_free", name: "Loose tab", cwd: "/home/owner", env: {} });
    const free = `term.${WS}.tt_free`;

    const attachable = AttachableSessionsResponseSchema.parse(await (await call("GET", "/board/attachable-sessions")).json());
    expect(attachable.sessions.map((session) => session.ref)).toEqual([free]);

    const attached = TaskResponseSchema.parse(await (await call("POST", `/tasks/${a.id}/sessions`, { ref: free })).json()).task;
    expect(attached.sessions.map((session) => [session.ref, session.role])).toEqual([[started.session?.ref, "main"], [free, "extra"]]);

    const taken = await call("POST", `/tasks/${b.id}/sessions`, { ref: free });
    expect(taken.status).toBe(409);
    expect(ProjectTaskErrorSchema.parse(await taken.json()).error.code).toBe("task_session_taken");
    expect((await call("POST", `/tasks/${b.id}/sessions`, { ref: `term.${WS}.tt_missing` })).status).toBe(404);
    expect((await call("POST", `/tasks/${b.id}/sessions`, { ref: "chat_loose" })).status).toBe(400);
    expect((await call("POST", `/tasks/${b.id}/sessions`, { ref: "../etc" })).status).toBe(400);

    const detached = TaskResponseSchema.parse(await (await call("DELETE", `/tasks/${a.id}/sessions/${started.session?.ref}`)).json()).task;
    expect(detached.sessions.map((session) => [session.ref, session.role])).toEqual([[free, "main"]]);
    expect((await call("DELETE", `/tasks/${a.id}/sessions/${started.session?.ref}`)).status).toBe(404);
    expect((await activity(a)).map((entry) => entry.kind)).toContain("session_detached");
  });

  // Fault detected: the first 400 tabs were all linked, so a free tab later in the list was never offered.
  it("offers a free tab that comes after hundreds of linked ones", async () => {
    for (let index = 0; index < 450; index += 1) {
      fake.state.tabs.set(`tt_l${index}`, { workspaceId: WS, tabId: `tt_l${index}`, name: `Linked ${index}`, cwd: "/home/owner", env: {} });
    }
    fake.state.tabs.set("tt_late", { workspaceId: WS, tabId: "tt_late", name: "Late", cwd: "/home/owner", env: {} });
    const free = `term.${WS}.tt_late`;
    sessions.boundRefs = async (_scope, refs) => new Set(refs.filter((ref) => ref !== free));
    const attachable = AttachableSessionsResponseSchema.parse(await (await call("GET", "/board/attachable-sessions")).json());
    expect(attachable.sessions.map((session) => session.ref)).toEqual([free]);
  });

  // Fault detected: an imported task's saved worktree kept a null branch, so its PR could never open.
  it("records the branch of an imported task's saved worktree so its PR can open", async () => {
    const task = await create("Imported", { status: "in_progress" });
    fake.state.worktrees.set("wt_legacy", { id: "wt_legacy", path: "/home/owner/worktrees/board-demo/wt_legacy", branch: "feature/legacy" });
    await db.updateTable("project_tasks").set({ worktree_id: "wt_legacy", branch: null }).where("id", "=", task.id).execute();
    const body = StartTaskResponseSchema.parse((await start(task, { kind: "terminal", clientRequestId: "req_legacy" })).body);
    expect(body.task).toMatchObject({ worktreeId: "wt_legacy", branch: "feature/legacy" });
    expect((await call("POST", `/tasks/${task.id}/pull-request`, {})).status).toBe(200);
    expect(fake.state.opened).toEqual([{ branch: "feature/legacy", title: "BD-1: Imported" }]);
  });

  // Fault detected: an imported task whose saved worktree was deleted kept the dead link and a null branch, so its PR could never open.
  it("replaces an imported task's deleted worktree link with the new one", async () => {
    const task = await create("Imported gone", { status: "in_progress" });
    await db.updateTable("project_tasks").set({ worktree_id: "wt_deleted", branch: null }).where("id", "=", task.id).execute();
    const body = StartTaskResponseSchema.parse((await start(task, { kind: "terminal", clientRequestId: "req_imported_gone" })).body);
    const branch = taskBranchName("BD-1", "Imported gone");
    const replacement = [...fake.state.worktrees.values()].find((worktree) => worktree.branch === branch)!;
    expect(body.task).toMatchObject({ worktreeId: replacement.id, branch });
    expect((await call("POST", `/tasks/${task.id}/pull-request`, {})).status).toBe(200);
    expect(fake.state.opened).toEqual([{ branch, title: "BD-1: Imported gone" }]); // A concurrent start that already replaced the dead link keeps its live worktree.
    expect(await sessions.recordWorktree({ ownerId: OWNER.id, projectId: PROJECT.id }, task.id, "wt_loser", "task/loser", "wt_deleted"))
      .toMatchObject({ worktree_id: replacement.id, branch });
  });

  // Fault detected: after its worktree was removed, the task showed the project folder's edits as its own.
  it("does not show the project folder's changes as a task's once its worktree is gone", async () => {
    const task = await create("Gone worktree", { status: "in_progress" });
    await start(task, { kind: "terminal", clientRequestId: "req_gone" });
    expect(TaskGitResponseSchema.parse(await (await call("GET", `/tasks/${task.id}/git`)).json()).git).toMatchObject({ dirty: true, changedFiles: 3 });
    fake.state.worktrees.clear();
    const git = TaskGitResponseSchema.parse(await (await call("GET", `/tasks/${task.id}/git`)).json()).git;
    expect(git).toMatchObject({ branch: "task/bd-1-gone-worktree", dirty: false, ahead: 0, behind: 0, changedFiles: 0 });
  });

  it("refuses to close a task while its agent works unless forced, and keeps the sessions", async () => {
    const task = await create("Closing", { status: "in_progress" });
    const started = StartTaskResponseSchema.parse((await start(task, { kind: "terminal", clientRequestId: "req_close" })).body);
    fake.state.statuses[started.session!.ref] = "working";
    expect((await get(task)).sessions[0]?.agentStatus).toBe("working");
    const refused = await call("POST", `/tasks/${task.id}/move`, { status: "done" });
    expect(refused.status).toBe(409);
    expect(ProjectTaskErrorSchema.parse(await refused.json()).error.code).toBe("task_agent_working");
    expect((await call("POST", `/tasks/${task.id}/move`, { status: "in_review" })).status).toBe(200);
    const forced = await call("POST", `/tasks/${task.id}/move`, { status: "canceled", force: true });
    expect(forced.status).toBe(200);
    const closed = TaskResponseSchema.parse(await forced.json()).task;
    expect(closed).toMatchObject({ status: "canceled", worktreeId: started.task.worktreeId, branch: started.task.branch });
    expect(closed.sessions).toHaveLength(1);
    fake.state.statuses[started.session!.ref] = "done";
    expect((await call("POST", `/tasks/${task.id}/move`, { status: "done" })).status).toBe(200);
  });

  it("reports git state, stores the PR summary and moves forward only on PR transitions", async () => {
    const task = await create("Ship it", { status: "todo" });
    await start(task, { kind: "terminal", clientRequestId: "req_ship" });
    const pr = (state: TaskPullRequest["state"]): PullRequestLookup => ({
      status: "ok", pullRequest: { number: 12, url: "https://github.com/o/r/pull/12", state, checks: "pending", review: "review_required" },
    });

    fake.state.pr = pr("open");
    const git = TaskGitResponseSchema.parse(await (await call("GET", `/tasks/${task.id}/git`)).json()).git;
    expect(git).toMatchObject({ branch: "task/bd-1-ship-it", dirty: true, ahead: 2, behind: 1, changedFiles: 3, prStatus: "ok" });
    expect(git.pullRequest?.number).toBe(12);
    let current = await get(task);
    expect(current).toMatchObject({ status: "in_review", pullRequest: { number: 12, state: "open" } });

    // A person moves it back; the same open PR does not move it again.
    await call("POST", `/tasks/${task.id}/move`, { status: "in_progress" });
    await call("GET", `/tasks/${task.id}/git`);
    expect(fake.state.prCalls).toBe(1);
    clock += 61_000;
    fake.state.pr = { status: "ok", pullRequest: { ...(pr("open") as { pullRequest: TaskPullRequest }).pullRequest, checks: "passing" } };
    await call("GET", `/tasks/${task.id}/git`);
    expect(fake.state.prCalls).toBe(2);
    expect(await get(task)).toMatchObject({ status: "in_progress", pullRequest: { checks: "passing" } });

    // A task someone canceled never comes back on merge.
    await call("POST", `/tasks/${task.id}/move`, { status: "canceled", force: true });
    fake.state.pr = pr("merged");
    clock += 61_000;
    await call("GET", `/tasks/${task.id}/git`);
    current = await get(task);
    expect(current.status).toBe("canceled");
    const kinds = (await activity(task)).map((entry) => `${entry.kind}:${entry.actor}`);
    expect(kinds.filter((kind) => kind.startsWith("pr_opened"))).toHaveLength(1);
  });

  it("moves a merged PR's task to done and opens a PR through the port", async () => {
    const task = await create("Merge me", { status: "in_progress" });
    await start(task, { kind: "terminal", clientRequestId: "req_merge" });
    fake.state.pr = { status: "ok", pullRequest: { number: 5, url: "https://github.com/o/r/pull/5", state: "open", checks: "passing", review: "approved" } };
    const opened = TaskPullRequestResponseSchema.parse(await (await call("POST", `/tasks/${task.id}/pull-request`, {})).json());
    expect(fake.state.opened).toEqual([{ branch: "task/bd-1-merge-me", title: "BD-1: Merge me" }]);
    expect(opened.task).toMatchObject({ status: "in_review", pullRequest: { number: 5 } });
    fake.state.pr = { status: "ok", pullRequest: { number: 5, url: "https://github.com/o/r/pull/5", state: "merged", checks: "passing", review: "approved" } };
    expect((await call("GET", `/tasks/${task.id}/git`)).status).toBe(200);
    // Cached for 60 s: the opened PR is what the cache holds until it expires.
    expect((await get(task)).status).toBe("in_review");
    clock += 61_000;
    expect((await call("GET", `/tasks/${task.id}/git`)).status).toBe(200);
    expect((await get(task))).toMatchObject({ status: "done", pullRequest: { state: "merged" } });
    const log = await activity(task);
    expect(log.map((entry) => entry.kind)).toEqual(expect.arrayContaining(["pr_opened", "pr_merged"]));
    expect(log.at(-1)).toMatchObject({ kind: "moved", actor: "system:automation", summary: "In review → Done" });
  });

  // Fault detected: a refresh that looked the branch up before a PR was opened finished afterwards
  // and replaced the new open PR with the branch's older merged one, moving the card to Done.
  it("keeps a newly opened PR when an older refresh of the branch finishes after it", async () => {
    const task = await create("Reopen", { status: "in_progress" });
    await start(task, { kind: "terminal", clientRequestId: "req_reopen" });
    const merged: PullRequestLookup = { status: "ok", pullRequest: { number: 1, url: "https://github.com/o/r/pull/1", state: "merged", checks: "passing", review: "approved" } };
    const opened: PullRequestLookup = { status: "ok", pullRequest: { number: 2, url: "https://github.com/o/r/pull/2", state: "open", checks: "pending", review: "none" } };
    let release!: () => void;
    fake.state.findGate = new Promise<void>((resolve) => { release = resolve; });
    fake.state.pr = merged;
    const slowRefresh = call("GET", `/tasks/${task.id}/git`);
    await expect.poll(() => fake.state.prCalls).toBe(1);

    clock += 1_000;
    fake.state.pr = opened;
    const created = TaskPullRequestResponseSchema.parse(await (await call("POST", `/tasks/${task.id}/pull-request`, {})).json());
    expect(created.task).toMatchObject({ status: "in_review", pullRequest: { number: 2 } });

    release();
    fake.state.findGate = null;
    const stale = TaskGitResponseSchema.parse(await (await slowRefresh).json()).git;
    expect(stale.pullRequest).toMatchObject({ number: 2, state: "open" });
    expect(await get(task)).toMatchObject({ status: "in_review", pullRequest: { number: 2, state: "open" } });
    expect((await activity(task)).map((entry) => entry.kind)).not.toContain("pr_merged");

    // The cache still holds the opened PR, not the older lookup.
    const cached = TaskGitResponseSchema.parse(await (await call("GET", `/tasks/${task.id}/git`)).json()).git;
    expect(fake.state.prCalls).toBe(1);
    expect(cached.pullRequest).toMatchObject({ number: 2 });
  });

  it("answers prStatus unavailable, not an error, when gh is missing or signed out", async () => {
    const task = await create("No gh");
    await start(task, { kind: "terminal", clientRequestId: "req_nogh" });
    fake.state.pr = { status: "unavailable" };
    const response = await call("GET", `/tasks/${task.id}/git`);
    expect(response.status).toBe(200);
    const git = TaskGitResponseSchema.parse(await response.json()).git;
    expect(git).toMatchObject({ prStatus: "unavailable", pullRequest: null, branch: "task/bd-1-no-gh" });
    const pr = await call("POST", `/tasks/${task.id}/pull-request`, {});
    expect(pr.status).toBe(200);
    expect(TaskPullRequestResponseSchema.parse(await pr.json()).git.prStatus).toBe("unavailable");
  });

  it("refuses a pull request for a task without a branch and validates bodies", async () => {
    const task = await create("No branch");
    expect((await call("POST", `/tasks/${task.id}/pull-request`, {})).status).toBe(400);
    expect((await call("POST", `/tasks/${task.id}/start`, { kind: "chat", branch: "evil" })).status).toBe(400);
    expect((await call("POST", `/tasks/${task.id}/start`, { kind: "chat", clientRequestId: "nope" })).status).toBe(400);
  });

  it("refreshes the PR after 60 s even when the board keeps reading it", async () => {
    const task = await create("Busy reader");
    await start(task, { kind: "terminal", clientRequestId: "req_reader" });
    fake.state.pr = { status: "ok", pullRequest: { number: 3, url: "https://github.com/o/r/pull/3", state: "open", checks: "pending", review: "none" } };
    await call("GET", `/tasks/${task.id}/git`);
    expect(fake.state.prCalls).toBe(1);
    clock += 40_000;
    await call("GET", `/tasks/${task.id}/git`);
    expect(fake.state.prCalls).toBe(1);
    clock += 30_000;
    await call("GET", `/tasks/${task.id}/git`);
    expect(fake.state.prCalls).toBe(2);
  });

  it("serves git state but skips storing the PR and automation when the project fence rejects writes", async () => {
    const task = await create("Fenced", { status: "in_progress" });
    await start(task, { kind: "terminal", clientRequestId: "req_fenced" });
    fake.state.pr = { status: "ok", pullRequest: { number: 9, url: "https://github.com/o/r/pull/9", state: "open", checks: "passing", review: "none" } };
    fenceClosed = true;
    const response = await call("GET", `/tasks/${task.id}/git`);
    expect(response.status).toBe(200);
    expect(TaskGitResponseSchema.parse(await response.json()).git).toMatchObject({ prStatus: "ok", pullRequest: { number: 9 } });
    expect(fenced).toEqual([PROJECT.id]);
    fenceClosed = false;
    expect(await get(task)).toMatchObject({ status: "in_progress", pullRequest: null });
    clock += 61_000;
    await call("GET", `/tasks/${task.id}/git`);
    expect(await get(task)).toMatchObject({ status: "in_review", pullRequest: { number: 9 } });
  });

  it("marks closed tabs unavailable and does not count them toward the terminal limit", async () => {
    const task = await create("Stale");
    const tab = StartTaskResponseSchema.parse((await start(task, { kind: "terminal", clientRequestId: "req_stale_tab" })).body);
    expect((await get(task)).sessions.map((session) => session.unavailable)).toEqual([undefined]);

    fake.state.tabs.delete(tab.session!.ref.split(".")[2]!);
    const stale = await get(task);
    expect(stale.sessions.map((session) => [session.ref, session.unavailable, session.agentStatus])).toEqual([[tab.session!.ref, true, "idle"]]);

    for (let index = 0; index < 16; index += 1) {
      expect((await start(task, { kind: "terminal", clientRequestId: `req_live${index}` })).status).toBe(201);
    }
    const full = await get(task);
    expect(full.sessions.filter((session) => !session.unavailable)).toHaveLength(16);
    expect(full.sessions.some((session) => session.unavailable)).toBe(false);
    expect(full.sessions.filter((session) => session.role === "main")).toHaveLength(1);
    expect((await start(task, { kind: "terminal", clientRequestId: "req_live16" })).status).toBe(409);
  });

  it("keeps terminals available when the liveness source fails", async () => {
    const task = await create("Flaky source");
    await start(task, { kind: "terminal", clientRequestId: "req_flaky_source" });
    fake.ports.terminals.existingRefs = async () => { throw new Error("terminal runtime down"); };
    expect((await get(task)).sessions.map((session) => session.unavailable)).toEqual([undefined]);
  });

  describe("before a task chat's first message", () => {
    // Fault detected: the board opens the chat directly, so a fresh task never got its worktree or branch.
    it("gives a board-created task its worktree and branch and binds the chat to it", async () => {
      const task = await withChat(await create("Fresh card"));
      await work.prepareFirstTurn(OWNER, task.chatId!);
      const after = await get(task);
      expect(after).toMatchObject({ branch: "task/bd-1-fresh-card", status: "backlog" });
      expect(fake.state.bound.get(task.chatId!)).toBe(after.worktreeId);
      await work.prepareFirstTurn(OWNER, task.chatId!);
      expect(fake.state.worktrees.size).toBe(1);
    });

    it("leaves chats started directly, backfilled chats and chats without a task in the project folder", async () => {
      for (const createdBy of ["system:chat", "system:backfill"]) {
        const task = await withChat(await create(`By ${createdBy}`));
        await db.updateTable("project_tasks").set({ created_by: createdBy }).where("id", "=", task.id).execute();
        await work.prepareFirstTurn(OWNER, task.chatId!);
      }
      await work.prepareFirstTurn(OWNER, "chat_unknown");
      expect(fake.state.worktrees.size).toBe(0);
      expect(fake.state.bound.size).toBe(0);
    });

    it("keeps a start that asked for no worktree in the project folder", async () => {
      const task = await withChat(await create("In place"));
      expect((await start(task, { kind: "chat", worktree: "none", clientRequestId: "req_none" })).status).toBe(201);
      await work.prepareFirstTurn(OWNER, task.chatId!);
      expect(fake.state.worktrees.size).toBe(0);
    });

    it("skips projects that are not git repositories", async () => {
      const task = await withChat(await create("No git"));
      fake.state.git = false;
      await work.prepareFirstTurn(OWNER, task.chatId!);
      expect(fake.state.bound.size).toBe(0);
      expect((await get(task)).worktreeId).toBeNull();
    });

    // Fault detected: a failed checkout let the message run in the project folder and used up the only attempt.
    it("refuses the message when the worktree fails, and prepares it on the retry", async () => {
      const task = await withChat(await create("Flaky checkout"));
      const ensure = fake.ports.worktrees.ensure;
      fake.ports.worktrees.ensure = async () => { throw new Error("checkout failed"); };
      await expect(work.prepareFirstTurn(OWNER, task.chatId!)).rejects.toMatchObject({ code: "task_session_unavailable" });
      expect(fake.state.bound.size).toBe(0);
      fake.ports.worktrees.ensure = ensure;
      await work.prepareFirstTurn(OWNER, task.chatId!);
      const after = await get(task);
      expect(after.branch).toBe("task/bd-1-flaky-checkout");
      expect(fake.state.bound.get(task.chatId!)).toBe(after.worktreeId);
    });

    // Fault detected: a message typed in a board task's chat reached the agent without the task's title or description.
    it("returns the task's brief for its first message, also when the turn runs without a worktree", async () => {
      const task = await withChat(await create("Fix login", { description: "Users get logged out." }));
      expect(await work.prepareFirstTurn(OWNER, task.chatId!)).toBe("BD-1: Fix login\n\nUsers get logged out.");
      const other = await withChat(await create("No worktree"));
      expect(await work.prepareFirstTurn(OWNER, other.chatId!, undefined, { worktree: false })).toBe("BD-2: No worktree");
      expect((await get(other)).worktreeId).toBeNull();
      fake.state.git = false;
      const plain = await withChat(await create("Plain folder"));
      expect(await work.prepareFirstTurn(OWNER, plain.chatId!)).toBe("BD-3: Plain folder");
    });

    it("gives no brief to chats started directly, chats without a task or a task whose start already sent it", async () => {
      const direct = await withChat(await create("Direct"));
      await db.updateTable("project_tasks").set({ created_by: "system:chat" }).where("id", "=", direct.id).execute();
      expect(await work.prepareFirstTurn(OWNER, direct.chatId!)).toBeNull();
      expect(await work.prepareFirstTurn(OWNER, "chat_unknown")).toBeNull();
      const started = await withChat(await create("Started"));
      expect((await start(started, { kind: "chat", clientRequestId: "req_brief_start" })).status).toBe(201);
      expect(await work.prepareFirstTurn(OWNER, started.chatId!)).toBeNull();
    });

    it("keeps a long brief within one chat message", async () => {
      const task = await withChat(await create("Long", { description: "é".repeat(50_000) }));
      const brief = (await work.prepareFirstTurn(OWNER, task.chatId!))!;
      expect(brief.length).toBeLessThanOrEqual(16_000);
      expect(brief.startsWith("BD-1: Long\n\néé")).toBe(true);
      expect(brief.endsWith("[Description shortened. The task on the board has all of it.]")).toBe(true);
    });

    // Fault detected: a start that chose the project folder while preparation waited for the fence was overruled.
    it("keeps a root chosen while it waited for the project's write admission", async () => {
      const task = await withChat(await create("Raced start"));
      expect(await work.prepareFirstTurn(OWNER, task.chatId!, async (_caller, _projectId, run) => {
        expect((await start(task, { kind: "chat", worktree: "none", clientRequestId: "req_raced" })).status).toBe(201);
        return run();
      })).toBeNull();
      expect(fake.state.worktrees.size).toBe(0);
      expect(fake.state.bound.size).toBe(0);
    });
  });
});
