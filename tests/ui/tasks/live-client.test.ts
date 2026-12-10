// Outcome: Studio Tasks (3e.5) lists the open tasks assigned to the person across their project boards, keyed by
// their Linear issue when linked, with the agent working on each, and Start agent prepares the task's chat on a new
// branch through the board's start action.
// Faults detected: tasks of other people, done/cancelled/archived tasks or agents' own tasks shown as "assigned to you";
// a Linear-linked task under the board key or source; the terminal agent's status lost; Start on the wrong project or
// without a retry-safe request id; one broken board hiding the others; raw gateway errors reaching the page.
import { describe, expect, it, vi } from "vitest";
import { createStudioTaskGateway } from "@matrix-os/client";
import { ListTasksResponseSchema, ProjectTaskSchema } from "@matrix-os/contracts/project-tasks";
import { createLiveTaskClient } from "../../../packages/ui/src/tasks/live-client.js";

const ME = "user:owner_1";
const task = (n: number, patch: Record<string, unknown> = {}) => ProjectTaskSchema.parse({
  id: `task_m${n}`, projectId: "proj_matrix", number: n, key: `MOS-${n}`, title: `Task ${n}`, description: "", status: "todo", priority: "none",
  rank: `a${n}`, assignee: ME, labels: [], parentTaskId: null, blockedBy: [], dueAt: null, worktreeId: null, branch: null, pullRequest: null,
  externalLink: null, chatId: `chat_t${n}`, chatStatus: "idle", sessions: [], commentCount: 0, createdBy: ME,
  createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-09T08:00:00.000Z", archivedAt: null, revision: 1, ...patch,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const members = [{ actor: ME, name: "Hamed", handle: "hamed" }, { actor: "user:someone", name: "Sam", handle: "sam" }];

function gateway(overrides: Record<string, (url: URL, init?: RequestInit) => Response> = {}) {
  const calls: { path: string; method: string; body?: unknown }[] = [];
  const routes: Record<string, (url: URL, init?: RequestInit) => Response> = {
    "GET /api/identity": () => json({ handle: "hamed" }),
    "GET /api/workspace/projects": () => json({ projects: [{ slug: "matrix-os", name: "matrix-os" }, { slug: "kiki", name: "kiki" }], nextCursor: null }),
    "GET /api/projects/matrix-os/board/members": () => json({ members }),
    "GET /api/projects/kiki/board/members": () => json({ members }),
    "GET /api/projects/matrix-os/tasks": (url) => json(ListTasksResponseSchema.parse({ nextCursor: null, tasks: url.searchParams.get("assignee") === ME ? [
      task(742, { externalLink: { provider: "linear", key: "ENG-742", url: "https://linear.app/x/issue/ENG-742" }, status: "in_progress", sessions: [{ ref: "term.tws_x.tt_y", kind: "terminal", title: "claude", role: "main", agentStatus: "working", harness: "claude" }] }),
      task(733, { externalLink: { provider: "linear", key: "ENG-733", url: "https://linear.app/x/issue/ENG-733" } }),
      task(5, { status: "done" }),
      task(6, { archivedAt: "2026-12-08T10:00:00.000Z" }),
    ] : [task(99, { assignee: "user:someone" })] })),
    "GET /api/projects/kiki/tasks": () => json({ code: "unavailable" }, 503),
    ...overrides,
  };
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    const url = new URL(path, "http://gateway");
    calls.push({ path: url.pathname + url.search, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const handler = routes[`${init?.method ?? "GET"} ${url.pathname}`];
    return handler ? handler(url, init) : json({ code: "not_found" }, 404);
  });
  return { request, calls };
}

describe("live task client", () => {
  it("lists open tasks assigned to the person, Linear-keyed, with the agent on each, and keeps going when one board fails", async () => {
    const { request, calls } = gateway();
    const client = createLiveTaskClient({ gateway: createStudioTaskGateway(request) });
    const { items } = await client.list();
    expect(calls.some((c) => c.path === `/api/projects/matrix-os/tasks?assignee=${encodeURIComponent(ME)}`)).toBe(true);
    expect(items.map((t) => [t.key, t.title, t.project, t.state, t.sourceId])).toEqual([
      ["ENG-742", "Task 742", "matrix-os", "In progress", "linear-ENG"],
      ["ENG-733", "Task 733", "matrix-os", "Todo", "linear-ENG"],
    ]);
    expect(items[0]!.agent).toEqual({ agent: "claude", status: "working" });
    expect(items[1]!.agent).toBeNull();
    expect((await client.sources()).items).toEqual([{ id: "linear-ENG", kind: "linear", label: "Linear · ENG" }]);
  });

  it("labels unlinked tasks by their board key and project", async () => {
    const { request } = gateway({
      "GET /api/projects/matrix-os/tasks": () => json(ListTasksResponseSchema.parse({ nextCursor: null, tasks: [task(12, { chatStatus: "blocked" })] })),
    });
    const client = createLiveTaskClient({ gateway: createStudioTaskGateway(request) });
    const { items } = await client.list();
    expect(items[0]).toMatchObject({ key: "MOS-12", sourceId: "board-matrix-os", agent: { agent: "Matrix", status: "needs-you" } });
    expect((await client.sources()).items).toEqual([{ id: "board-matrix-os", kind: "board", label: "Board · matrix-os" }]);
  });

  it("starts the task's chat on a new branch on the task's own project, with a retry-safe id", async () => {
    const { request, calls } = gateway({
      "POST /api/projects/matrix-os/tasks/task_m733/start": () => json({ task: task(733, { chatStatus: "working", branch: "mos-733" }), session: null }, 201),
    });
    const client = createLiveTaskClient({ gateway: createStudioTaskGateway(request) });
    await client.list();
    const started = await client.startAgent("task_m733");
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.path).toBe("/api/projects/matrix-os/tasks/task_m733/start");
    expect(post.body).not.toHaveProperty("worktree");
    expect(post.body).toMatchObject({ kind: "chat", clientRequestId: expect.stringMatching(/^req_[A-Za-z0-9_-]+$/) });
    expect(started).toMatchObject({ id: "task_m733", agent: { agent: "Matrix", status: "working" }, chatId: "chat_t733" });
  });

  it("fails with generic copy when the boards can't be read", async () => {
    const { request } = gateway({ "GET /api/workspace/projects": () => json({ error: "EACCES /home/matrix/projects" }, 500) });
    await expect(createLiveTaskClient({ gateway: createStudioTaskGateway(request) }).list()).rejects.toThrow("Tasks are unavailable right now.");
  });

  it("lists sources even when asked before the task list (the page loads both at once)", async () => {
    const { request } = gateway();
    const client = createLiveTaskClient({ gateway: createStudioTaskGateway(request) });
    const [sources] = await Promise.all([client.sources(), client.list()]);
    expect(sources.items).toEqual([{ id: "linear-ENG", kind: "linear", label: "Linear · ENG" }]);
  });
});

