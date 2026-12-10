// Outcome: Studio Tasks (3e.5) shows what the gateway's `tasks.*` operations list as assigned to the person
// (spec 2797): open board tasks plus Linear and GitHub issues, with one chip per source, and Start agent prepares
// a board task's chat on a new branch through the board's start action. (Which board tasks count as assigned,
// Linear keying and per-board failure isolation moved to the gateway: tests/gateway/tasks-operations.test.ts.)
// Faults detected: rows past the first page dropped or fetched forever; chips not from the gateway; Start on the
// wrong project, without a retry-safe request id, or on a Linear/GitHub issue that has no board task; raw
// gateway errors reaching the page.
import { describe, expect, it, vi } from "vitest";
import { createStudioTaskGateway } from "@matrix-os/client";
import { ProjectTaskSchema } from "@matrix-os/contracts/project-tasks";
import type { Task } from "@matrix-os/contracts/tasks";
import { createLiveTaskClient } from "../../../packages/ui/src/tasks/live-client.js";

const ME = "user:owner_1";
const boardTask = (n: number, patch: Record<string, unknown> = {}) => ProjectTaskSchema.parse({
  id: `task_m${n}`, projectId: "proj_matrix", number: n, key: `MOS-${n}`, title: `Task ${n}`, description: "", status: "todo", priority: "none",
  rank: `a${n}`, assignee: ME, labels: [], parentTaskId: null, blockedBy: [], dueAt: null, worktreeId: null, branch: null, pullRequest: null,
  externalLink: null, chatId: `chat_t${n}`, chatStatus: "idle", sessions: [], commentCount: 0, createdBy: ME,
  createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-09T08:00:00.000Z", archivedAt: null, revision: 1, ...patch,
});
const row = (n: number, patch: Partial<Task> = {}): Task => ({
  id: `linear:ENG-${n}`, sourceId: "linear-ENG", key: `ENG-${n}`, title: `Issue ${n}`, project: "Studio", state: "Todo", agent: null,
  url: `https://linear.app/acme/issue/ENG-${n}`, ...patch,
});
const { url: _boardUrl, ...BOARD_ROW } = row(733, { id: "task_m733", projectSlug: "matrix-os", project: "Matrix OS", chatId: "chat_t733" });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ok = (result: unknown) => json({ ok: true, result });

function gateway(overrides: Record<string, (body: Record<string, unknown>) => Response> = {}) {
  const calls: { path: string; method: string; body?: Record<string, unknown> }[] = [];
  const routes: Record<string, (body: Record<string, unknown>) => Response> = {
    "POST /api/v1/tasks.sources.list": () => ok({ items: [{ id: "linear-ENG", kind: "linear", label: "Linear · ENG" }] }),
    "POST /api/v1/tasks.assigned.list": (body) => body.cursor === "50"
      ? ok({ items: [row(51)], nextCursor: null })
      : ok({ items: [BOARD_ROW, ...Array.from({ length: 49 }, (_, i) => row(i + 1))], nextCursor: "50" }),
    ...overrides,
  };
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    const url = new URL(path, "http://gateway");
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ path: url.pathname + url.search, method: init?.method ?? "GET", ...(body ? { body } : {}) });
    const handler = routes[`${init?.method ?? "GET"} ${url.pathname}`];
    return handler ? handler(body ?? {}) : json({ code: "not_found" }, 404);
  });
  return { request, calls };
}

describe("live task client", () => {
  it("lists every page of the assigned tasks and the gateway's sources", async () => {
    const { request, calls } = gateway();
    const client = createLiveTaskClient({ gateway: createStudioTaskGateway(request) });
    const { items } = await client.list();
    expect(items).toHaveLength(51);
    expect(items[0]).toEqual(BOARD_ROW);
    expect(items.at(-1)!.key).toBe("ENG-51");
    expect(calls.filter((c) => c.path === "/api/v1/tasks.assigned.list").map((c) => c.body)).toEqual([{}, { cursor: "50" }]);
    expect((await client.sources()).items).toEqual([{ id: "linear-ENG", kind: "linear", label: "Linear · ENG" }]);
  });

  it("stops after the most rows a list can hold, even if the gateway keeps offering pages", async () => {
    const { request, calls } = gateway({
      "POST /api/v1/tasks.assigned.list": (body) => {
        const from = Number(body.cursor ?? 0);
        return ok({ items: Array.from({ length: 50 }, (_, i) => row(from + i + 1)), nextCursor: String(from + 50) });
      },
    });
    const { items } = await createLiveTaskClient({ gateway: createStudioTaskGateway(request) }).list();
    expect(items).toHaveLength(200);
    expect(calls.filter((c) => c.path === "/api/v1/tasks.assigned.list")).toHaveLength(4);
  });

  it("starts a board task's chat on a new branch on the task's own project, with a retry-safe id", async () => {
    const { request, calls } = gateway({
      "POST /api/projects/matrix-os/tasks/task_m733/start": () => json({ task: boardTask(733, { chatStatus: "working", branch: "mos-733" }), session: null }, 201),
    });
    const client = createLiveTaskClient({ gateway: createStudioTaskGateway(request) });
    await client.list();
    const started = await client.startAgent("task_m733");
    const post = calls.find((c) => c.path.endsWith("/start"))!;
    expect(post.path).toBe("/api/projects/matrix-os/tasks/task_m733/start");
    expect(post.body).not.toHaveProperty("worktree");
    expect(post.body).toMatchObject({ kind: "chat", clientRequestId: expect.stringMatching(/^req_[A-Za-z0-9_-]+$/) });
    expect(started).toMatchObject({ id: "task_m733", project: "Matrix OS", projectSlug: "matrix-os", agent: { agent: "Matrix", status: "working" }, chatId: "chat_t733" });
  });

  it("does not start an agent on a Linear or GitHub issue that has no board task", async () => {
    const { request, calls } = gateway();
    const client = createLiveTaskClient({ gateway: createStudioTaskGateway(request) });
    await client.list();
    await expect(client.startAgent("linear:ENG-1")).rejects.toThrow("Start agent works on project board tasks.");
    expect(calls.some((c) => c.path.endsWith("/start"))).toBe(false);
  });

  it("fails with generic copy when the gateway can't list tasks", async () => {
    const { request } = gateway({ "POST /api/v1/tasks.assigned.list": () => json({ ok: false, error: { code: "unavailable", message: "EACCES /home/matrix" } }, 503) });
    await expect(createLiveTaskClient({ gateway: createStudioTaskGateway(request) }).list()).rejects.toThrow("Tasks are unavailable right now.");
  });

  it("lists sources even when asked before the task list (the page loads both at once)", async () => {
    const { request } = gateway();
    const client = createLiveTaskClient({ gateway: createStudioTaskGateway(request) });
    const [sources] = await Promise.all([client.sources(), client.list()]);
    expect(sources.items).toEqual([{ id: "linear-ENG", kind: "linear", label: "Linear · ENG" }]);
  });
});

