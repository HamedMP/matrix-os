// Outcome: Studio Tasks reads one merged, bounded list of what is assigned to the owner (spec 2797): their open
// project-board tasks plus the open issues assigned to them in each connected Linear and GitHub account, with
// one chip per Linear team, GitHub repo and board.
// Faults detected: pull requests, closed/archived or other people's tasks listed; a Linear issue shown twice
// when a board task links it; Start-agent rows without their board; external rows without a link or with an
// agent; one failing source hiding the others or leaking provider text; an empty list when every source
// failed; unbounded pages or a cursor that skips rows; apps, tokens or other users reading the owner's issues;
// the platform called again for every page.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectTaskSchema, type ProjectTask } from "@matrix-os/contracts/project-tasks";
import { AssignedTasksPageSchema, TaskSourceListSchema } from "@matrix-os/contracts/tasks";
import { createBotIntegrationClient, type BotIntegrationTransport } from "../../packages/gateway/src/bots/integration-client.js";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../packages/gateway/src/public-api/operation-handlers.js";
import { createBoardTaskReader } from "../../packages/gateway/src/tasks/board-reader.js";
import { registerTaskOperations } from "../../packages/gateway/src/tasks/operations.js";

const OWNER = "owner_1";
const ME = `user:${OWNER}`;
const principal = { userId: OWNER, source: "jwt" } as const;
const owner = { identity: "matrix-owner", binding: "owner" };
let flagOn = true;
const lookup = createOperationHandlerLookup({ isEnabled: async (flag) => flag === "studio_v2_api" && flagOn });
const call = (name: "tasks.sources.list" | "tasks.assigned.list", input: unknown = {}, who: typeof principal | { userId: string; source: string } = principal, app = owner) =>
  lookup(name)!(who as never, input, app);

const task = (n: number, patch: Partial<ProjectTask> = {}) => ProjectTaskSchema.parse({
  id: `task_m${n}`, projectId: "proj_matrix", number: n, key: `MOS-${n}`, title: `Task ${n}`, description: "", status: "todo", priority: "none",
  rank: `a${n}`, assignee: ME, labels: [], parentTaskId: null, blockedBy: [], dueAt: null, worktreeId: null, branch: null, pullRequest: null,
  externalLink: null, chatId: `chat_t${n}`, chatStatus: "idle", sessions: [], commentCount: 0, createdBy: ME,
  createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-09T08:00:00.000Z", archivedAt: null, revision: 1, ...patch,
});
const linearIssue = (n: number, patch: Record<string, unknown> = {}) => ({
  id: `lin_${n}`, identifier: `ENG-${n}`, title: `Linear ${n}`, url: `https://linear.app/acme/issue/ENG-${n}`,
  state: { name: "Todo", type: "unstarted" }, team: { key: "ENG", name: "Engineering" }, project: { name: "Studio" }, ...patch,
});
const githubIssue = (n: number, patch: Record<string, unknown> = {}) => ({
  id: 9000 + n, number: n, title: `GitHub ${n}`, html_url: `https://github.com/HamedMP/matrix-os/issues/${n}`, state: "open",
  repository: { name: "matrix-os", full_name: "HamedMP/matrix-os" }, ...patch,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface World {
  inventory: () => Response;
  linear: () => Response;
  github: () => Response;
  boards: Record<string, () => ProjectTask[]>;
  boardUnavailable?: boolean;
}
let world: World;
let reads: { path: string; body?: Record<string, unknown> }[];
let release: () => void;

function register(options: { integrations?: boolean } = {}) {
  const transport: BotIntegrationTransport = async (_owner, request) => {
    reads.push({ path: request.path, ...(request.body ? { body: request.body } : {}) });
    if (request.method === "GET" && request.path === "/") return world.inventory();
    if (request.path === "/read-call" && request.body?.service === "linear") return world.linear();
    if (request.path === "/read-call" && request.body?.service === "github") return world.github();
    return json({ error: "Unknown" }, 404);
  };
  const listTasks = vi.fn(async (caller: { actor: string }, slug: string, query: { assignee?: string }) => {
    const rows = world.boards[slug]!();
    return { tasks: rows.filter((t) => t.assignee === query.assignee || query.assignee === undefined).filter(() => caller.actor === ME), nextCursor: null };
  });
  release = registerTaskOperations({
    ownerIds: [OWNER],
    integrations: options.integrations === false ? null : createBotIntegrationClient(transport),
    board: createBoardTaskReader({
      projects: { listManagedProjects: async () => ({ projects: Object.keys(world.boards).map((slug) => ({ slug, name: slug === "matrix-os" ? "Matrix OS" : slug })) as never, nextCursor: null }) },
      service: () => (world.boardUnavailable ? null : { listTasks } as never),
    }),
  });
  return { listTasks };
}

beforeEach(() => {
  clearOperationHandlers();
  flagOn = true;
  reads = [];
  world = {
    inventory: () => json([
      { id: "conn_lin", service: "linear", account_label: "Work", status: "active" },
      { id: "conn_gh", service: "github", account_label: "hamedmp", status: "active" },
      { id: "conn_old", service: "github", account_label: "old", status: "revoked" },
    ]),
    linear: () => json({ service: "linear", action: "list_assigned_issues", data: { data: { viewer: { assignedIssues: {
      nodes: [linearIssue(742), linearIssue(750, { state: { name: "In Progress", type: "started" } }), linearIssue(751, { project: null })],
      pageInfo: { hasNextPage: false, endCursor: null },
    } } } } }),
    github: () => json({ service: "github", action: "list_assigned_issues", data: [
      githubIssue(3761), githubIssue(3762, { pull_request: { url: "https://api.github.com/repos/HamedMP/matrix-os/pulls/3762" } }),
    ] }),
    boards: {
      "matrix-os": () => [
        task(742, { status: "in_progress", externalLink: { provider: "linear", key: "ENG-742", url: "https://linear.app/acme/issue/ENG-742" },
          sessions: [{ ref: "term.tws_x.tt_y", kind: "terminal", title: "claude", role: "main", agentStatus: "working", harness: "claude" }] }),
        task(12, { chatStatus: "blocked" }),
        task(5, { status: "done" }),
        task(6, { archivedAt: "2026-12-08T10:00:00.000Z" }),
        task(99, { assignee: "user:someone" }),
      ],
    },
  };
});

afterEach(() => {
  release?.();
  clearOperationHandlers();
  vi.restoreAllMocks();
});

describe("tasks.assigned.list", () => {
  it("merges open board tasks with the open Linear and GitHub issues assigned to the owner", async () => {
    const { listTasks } = register();
    const reply = await call("tasks.assigned.list");
    expect(reply.ok).toBe(true);
    const page = AssignedTasksPageSchema.parse((reply as { result: unknown }).result);
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((t) => [t.id, t.sourceId, t.key, t.project, t.state])).toEqual([
      ["task_m742", "linear-ENG", "ENG-742", "Matrix OS", "In progress"],
      ["task_m12", "board-matrix-os", "MOS-12", "Matrix OS", "Todo"],
      ["linear:ENG-750", "linear-ENG", "ENG-750", "Studio", "In Progress"],
      ["linear:ENG-751", "linear-ENG", "ENG-751", "Engineering", "Todo"],
      ["github:HamedMP:matrix-os#3761", "github-HamedMP-matrix-os", "#3761", "matrix-os", "Open"],
    ]);
    const byId = new Map(page.items.map((t) => [t.id, t]));
    expect(byId.get("task_m742")).toMatchObject({ agent: { agent: "claude", status: "working" }, projectSlug: "matrix-os", chatId: "chat_t742" });
    expect(byId.get("task_m742")!.url).toBeUndefined();
    expect(byId.get("task_m12")).toMatchObject({ agent: { agent: "Matrix", status: "needs-you" }, projectSlug: "matrix-os" });
    expect(byId.get("linear:ENG-750")).toMatchObject({ agent: null, url: "https://linear.app/acme/issue/ENG-750" });
    expect(byId.get("linear:ENG-750")!.projectSlug).toBeUndefined();
    expect(byId.get("github:HamedMP:matrix-os#3761")).toMatchObject({ agent: null, url: "https://github.com/HamedMP/matrix-os/issues/3761" });
    // Typed read actions on the exact connected account, through the read-only route; the board asks for the owner's tasks.
    expect(reads.filter((r) => r.path === "/read-call").map((r) => r.body)).toEqual([
      { service: "linear", action: "list_assigned_issues", label: "Work", params: { first: 50 }, connectionId: "conn_lin" },
      { service: "github", action: "list_assigned_issues", label: "hamedmp", params: { per_page: 50 }, connectionId: "conn_gh" },
    ]);
    expect(listTasks).toHaveBeenCalledWith(expect.objectContaining({ actor: ME }), "matrix-os", expect.objectContaining({ assignee: ME }));
  });

  it("pages through at most 50 rows at a time, filters by source, and reads the providers once for all pages", async () => {
    world.linear = () => json({ data: { data: { viewer: { assignedIssues: {
      nodes: Array.from({ length: 50 }, (_, i) => linearIssue(i + 1)), pageInfo: { hasNextPage: true, endCursor: "c50" },
    } } } } });
    world.github = () => json({ data: Array.from({ length: 10 }, (_, i) => githubIssue(i + 1)) });
    register();
    const first = AssignedTasksPageSchema.parse((await call("tasks.assigned.list") as { result: unknown }).result);
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).toBe("50");
    const second = AssignedTasksPageSchema.parse((await call("tasks.assigned.list", { cursor: "50" }) as { result: unknown }).result);
    expect(second.items).toHaveLength(12);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.items, ...second.items].map((t) => t.id)).size).toBe(62);
    const github = AssignedTasksPageSchema.parse((await call("tasks.assigned.list", { source: "github-HamedMP-matrix-os" }) as { result: unknown }).result);
    expect(github.items.map((t) => t.key)).toEqual(Array.from({ length: 10 }, (_, i) => `#${i + 1}`));
    expect(reads.filter((r) => r.path === "/read-call")).toHaveLength(2);
    expect(reads.filter((r) => r.path === "/")).toHaveLength(1);
  });

  it("keeps the other sources when one fails, without passing on provider text", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    world.linear = () => json({ error: "Linear said: token lin_secret_123 expired" }, 502);
    register();
    const reply = await call("tasks.assigned.list");
    const page = AssignedTasksPageSchema.parse((reply as { result: unknown }).result);
    expect(page.items.map((t) => t.key)).toEqual(["ENG-742", "MOS-12", "#3761"]);
    expect(JSON.stringify(reply)).not.toContain("lin_secret_123");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("lin_secret_123");
    expect(warn).toHaveBeenCalledWith("[tasks] source unavailable", expect.objectContaining({ source: "linear" }));
  });

  it("keeps the integrations when a board fails, and answers unavailable only when every source failed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    world.boards.kiki = () => { throw new Error("EACCES /home/matrix/projects/kiki"); };
    register();
    const page = AssignedTasksPageSchema.parse((await call("tasks.assigned.list") as { result: unknown }).result);
    expect(page.items.map((t) => t.key)).toContain("MOS-12");
    release();
    clearOperationHandlers();
    world.boardUnavailable = true;
    world.inventory = () => json({ error: "down" }, 503);
    register();
    expect(await call("tasks.assigned.list")).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });

  it("lists board tasks alone when no integration is connected", async () => {
    world.inventory = () => json([]);
    register();
    const page = AssignedTasksPageSchema.parse((await call("tasks.assigned.list") as { result: unknown }).result);
    expect(page.items.map((t) => t.key)).toEqual(["ENG-742", "MOS-12"]);
    expect(reads.filter((r) => r.path === "/read-call")).toEqual([]);
  });

  it("answers an empty page past the end", async () => {
    register();
    expect(await call("tasks.assigned.list", { cursor: "150" })).toEqual({ ok: true, result: { items: [], nextCursor: null } });
  });
});

describe("tasks.sources.list", () => {
  it("lists one source per Linear team, GitHub repo and board with tasks assigned to the owner", async () => {
    register();
    const reply = await call("tasks.sources.list");
    expect(TaskSourceListSchema.parse((reply as { result: unknown }).result).items).toEqual([
      { id: "linear-ENG", kind: "linear", label: "Linear · ENG" },
      { id: "board-matrix-os", kind: "board", label: "Board · Matrix OS" },
      { id: "github-HamedMP-matrix-os", kind: "github", label: "GitHub · matrix-os" },
    ]);
  });

  it("is empty when nothing is connected and no board has assigned tasks", async () => {
    world.boards = {};
    register({ integrations: false });
    expect(await call("tasks.sources.list")).toEqual({ ok: true, result: { items: [] } });
  });
});

describe("who may read tasks", () => {
  it("refuses apps, access tokens and anyone but the owner", async () => {
    register();
    for (const name of ["tasks.sources.list", "tasks.assigned.list"] as const) {
      expect(await call(name, {}, principal, { identity: "some-app", binding: "app:abc" })).toMatchObject({ ok: false, error: { code: "denied" } });
      expect(await call(name, {}, { userId: OWNER, source: "api-token" })).toMatchObject({ ok: false, error: { code: "denied" } });
      expect(await call(name, {}, { userId: "someone_else", source: "jwt" })).toMatchObject({ ok: false, error: { code: "denied" } });
    }
    expect(reads).toEqual([]);
  });

  it("is unavailable while the public API is off", async () => {
    flagOn = false;
    register();
    expect(await call("tasks.assigned.list")).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });
});
