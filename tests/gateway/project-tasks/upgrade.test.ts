import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Kysely, sql } from "kysely";
import { Hono } from "hono";
import { z } from "zod/v4";
import { ListTasksResponseSchema, TaskResponseSchema } from "@matrix-os/contracts/project-tasks";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { bootstrapProjectTaskDatabase, type ProjectTaskDatabase } from "../../../packages/gateway/src/project-tasks/database.js";
import { ProjectTaskRepository } from "../../../packages/gateway/src/project-tasks/repository.js";
import { ProjectTaskCommentRepository } from "../../../packages/gateway/src/project-tasks/comments.js";
import { ProjectTaskService } from "../../../packages/gateway/src/project-tasks/service.js";
import { ProjectTaskSessionRepository } from "../../../packages/gateway/src/project-tasks/sessions.js";
import { createProjectTaskRoutes } from "../../../packages/gateway/src/project-tasks/routes.js";
import { createLegacySessionResolver } from "../../../packages/gateway/src/project-tasks/legacy-sessions.js";
import type { TaskRecord } from "../../../packages/gateway/src/task-manager.js";

const OWNER = { type: "user" as const, id: "user_owner" };
const PROJECT = { id: "proj_demo", slug: "board-demo" };
const WS = `tws_${"a".repeat(32)}`;
const tab = (letter: string) => `tt_${letter.repeat(32)}`;

/** The task parser of installed Electron apps (desktop/src/renderer/src/stores/board.ts at 416497af07). */
const InstalledElectronTask = z.object({
  id: z.string().min(1), projectSlug: z.string().min(1), title: z.string(), description: z.string().nullish(),
  status: z.enum(["todo", "running", "waiting", "blocked", "complete", "archived"]),
  priority: z.enum(["low", "normal", "high", "urgent"]), order: z.number(), parentTaskId: z.string().nullish(),
  linkedSessionId: z.string().nullish(), linkedWorktreeId: z.string().nullish(), previewIds: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]), updatedAt: z.string().nullish(), revision: z.number().nullish(),
});

function record(id: string, overrides: Partial<TaskRecord>): TaskRecord {
  return {
    id, projectSlug: PROJECT.slug, title: `Legacy ${id}`, status: "todo", priority: "normal", order: 0, previewIds: [],
    createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-02T00:00:00.000Z", ...overrides,
  };
}

describe("upgrading a project with legacy tasks", () => {
  let db: Kysely<ProjectTaskDatabase>;
  let app: Hono;
  let records: Record<string, unknown>;

  async function build(tasks: TaskRecord[]) {
    db = new Kysely<ProjectTaskDatabase>({ dialect: (await createTestPGlite()).dialect });
    await bootstrapProjectTaskDatabase(db);
    const sessions = new ProjectTaskSessionRepository(db);
    const service = new ProjectTaskService({
      repository: new ProjectTaskRepository(db), comments: new ProjectTaskCommentRepository(db), members: async () => [],
      projects: { getProject: async (slug: string) => (slug === PROJECT.slug
        ? { ok: true as const, project: { ...PROJECT, name: "Board demo" } as never }
        : { ok: false as const, status: 404, error: { code: "not_found", message: "" } }) },
      legacyTasks: { listTasks: async () => ({ ok: true as const, tasks, nextCursor: null }) },
      legacySessions: createLegacySessionResolver({
        getSession: async (id: string) => {
          if (records[id] === "unreadable") throw new Error("EIO");
          return records[id]
            ? { ok: true as const, session: records[id] as never }
            : { ok: false as const, status: 404, error: { code: "not_found", message: "" } };
        },
      }),
      publish: async () => {}, sessions,
      agentStatus: { terminals: {
        statuses: async () => ({ [`term.${WS}.${tab("b")}`]: "working" as const }),
        existingRefs: async () => [`term.${WS}.${tab("b")}`, `term.${WS}.${tab("c")}`],
      } },
    });
    app = new Hono();
    app.route("/", createProjectTaskRoutes({ service, getOwnerScope: () => OWNER }));
  }
  const session = (letter: string, overrides: Record<string, unknown> = {}) => ({
    kind: "agent", agent: "codex", projectSlug: PROJECT.slug, ownerId: OWNER.id,
    runtime: { type: "zellij", status: "running" }, terminalRef: { workspaceId: WS, tabId: tab(letter) }, ...overrides,
  });
  const call = (method: string, path: string, body?: unknown) => app.request(`/api/projects/${PROJECT.slug}${path}`, {
    method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  async function boardTasks() {
    return ListTasksResponseSchema.parse(await (await call("GET", "/tasks?includeArchived=true")).json()).tasks;
  }
  async function installedElectronTasks() {
    const response = await call("GET", "/tasks?limit=100");
    expect(response.status).toBe(200);
    const body = await response.json() as { tasks: unknown[]; nextCursor: string | null };
    return body.tasks.map((task) => InstalledElectronTask.parse(task));
  }

  beforeEach(() => { records = {}; });
  afterEach(async () => { await db.destroy(); });

  // Fault detected: an upgraded card lost its running terminal and its working-agent status.
  it("links a live legacy session's terminal to its imported task", async () => {
    records.sess_live = session("b");
    await build([record("task_live", { status: "running", linkedSessionId: "sess_live" })]);
    const [task] = await boardTasks();
    expect(task!.sessions).toEqual([expect.objectContaining({
      ref: `term.${WS}.${tab("b")}`, kind: "terminal", role: "main", harness: "codex", agentStatus: "working",
    })]);
    expect(task!.sessions[0]!.unavailable ?? false).toBe(false);
    const close = await call("POST", "/tasks/task_live/move", { status: "done" });
    expect(close.status).toBe(409);
    expect(await close.json()).toMatchObject({ error: { code: "task_agent_working" } });
  });

  it("imports a task without a link when its session ended, is missing, or belongs elsewhere", async () => {
    records.sess_ended = session("b", { runtime: { type: "zellij", status: "exited" } });
    records.sess_owner = session("c", { ownerId: "user_other" });
    records.sess_project = session("c", { projectSlug: "another" });
    await build(["sess_ended", "sess_owner", "sess_project", "sess_missing"].map((id, order) => record(`task_${id}`, { order, linkedSessionId: id })));
    const tasks = await boardTasks();
    expect(tasks).toHaveLength(4);
    expect(tasks.flatMap((task) => task.sessions)).toEqual([]);
  });

  // The import runs once, so a link lost to a passing read failure would never come back.
  it("retries the import when a session record cannot be read", async () => {
    records.sess_live = "unreadable";
    await build([record("task_live", { linkedSessionId: "sess_live" })]);
    expect((await call("GET", "/tasks?includeArchived=true")).status).toBe(503);
    records.sess_live = session("b");
    expect((await boardTasks())[0]!.sessions).toHaveLength(1);
  });

  // Fault detected: installed Electron apps dropped every card after a gateway upgrade.
  it("answers the installed Electron app's list with cards its parser accepts", async () => {
    records.sess_live = session("b");
    await build([
      record("task_a", { order: 1, status: "running", linkedSessionId: "sess_live", linkedWorktreeId: "wt_abc" }),
      record("task_b", { order: 2, status: "complete", priority: "high" }),
    ]);
    const cards = await installedElectronTasks();
    expect(cards.map((card) => [card.id, card.status, card.priority]).sort()).toEqual([["task_a", "running", "normal"], ["task_b", "complete", "high"]]);
    expect(cards.find((card) => card.id === "task_a")).toMatchObject({
      projectSlug: PROJECT.slug, linkedSessionId: `${WS}:${tab("b")}`, linkedWorktreeId: "wt_abc",
    });
    for (const status of ["backlog", "in_review", "canceled"]) {
      await call("POST", "/tasks", { title: `New ${status}`, status, clientRequestId: `req_${status}` });
    }
    expect((await installedElectronTasks()).map((card) => card.status).sort()).toEqual(["complete", "complete", "running", "todo", "waiting"]);
  });

  // Fault detected: the installed app stops the session it just started when this write fails.
  it("accepts the installed Electron app's session link and stores it as the task's terminal", async () => {
    await build([record("task_a", {})]);
    records.sess_new = session("c");
    const response = await call("PATCH", "/tasks/task_a", { linkedSessionId: "sess_new", status: "running" });
    expect(response.status).toBe(200);
    const body = await response.json() as { task: unknown };
    expect(InstalledElectronTask.parse(body.task)).toMatchObject({ id: "task_a", status: "running", linkedSessionId: `${WS}:${tab("c")}` });
    const current = TaskResponseSchema.parse(await (await call("GET", "/tasks/task_a")).json()).task;
    expect(current).toMatchObject({ status: "in_progress" });
    expect(current.sessions.map((link) => link.ref)).toEqual([`term.${WS}.${tab("c")}`]);

    expect((await call("PATCH", "/tasks/task_a", { linkedSessionId: "sess_missing" })).status).toBe(404);
    expect((await call("PATCH", "/tasks/task_a", { linkedSessionId: "../etc" })).status).toBe(400);
    expect((await call("PATCH", "/tasks/task_a", { title: "No revision" })).status).toBe(400);
  });

  // Fault detected: a failed status change left the link saved while the app stopped the session it had started.
  it("saves neither the link nor the status when the status change fails", async () => {
    await build([record("task_a", {})]);
    records.sess_new = session("c");
    await boardTasks();
    await sql`CREATE FUNCTION refuse_move() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$ LANGUAGE plpgsql`.execute(db);
    await sql`CREATE TRIGGER refuse_move BEFORE UPDATE OF status ON project_tasks FOR EACH ROW EXECUTE FUNCTION refuse_move()`.execute(db);
    expect((await call("PATCH", "/tasks/task_a", { linkedSessionId: "sess_new", status: "running" })).status).toBe(503);
    expect((await boardTasks())[0]).toMatchObject({ status: "todo", sessions: [] });
    await sql`DROP TRIGGER refuse_move ON project_tasks`.execute(db);
    expect((await call("PATCH", "/tasks/task_a", { linkedSessionId: "sess_new", status: "running" })).status).toBe(200);
    expect((await boardTasks())[0]).toMatchObject({ status: "in_progress", sessions: [{ ref: `term.${WS}.${tab("c")}` }] });
  });
});
