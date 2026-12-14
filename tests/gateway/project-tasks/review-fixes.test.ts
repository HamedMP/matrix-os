import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Kysely } from "kysely";
import { Hono } from "hono";
import { ProjectTaskErrorSchema, TASK_LIMITS, spreadRanks } from "@matrix-os/contracts/project-tasks";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { bootstrapProjectTaskDatabase, type ProjectTaskDatabase } from "../../../packages/gateway/src/project-tasks/database.js";
import { ProjectTaskRepository } from "../../../packages/gateway/src/project-tasks/repository.js";
import { ProjectTaskCommentRepository } from "../../../packages/gateway/src/project-tasks/comments.js";
import { ProjectTaskService } from "../../../packages/gateway/src/project-tasks/service.js";
import { createProjectTaskAdmission, createProjectTaskRoutes } from "../../../packages/gateway/src/project-tasks/routes.js";
import type { TaskRecord } from "../../../packages/gateway/src/task-manager.js";

const OWNER = { type: "user" as const, id: "user_owner" };
const SCOPE = { ownerId: OWNER.id, projectId: "proj_demo" };

describe("board review fixes", () => {
  let db: Kysely<ProjectTaskDatabase>;
  let repository: ProjectTaskRepository;
  let legacyResult: { ok: true; tasks: TaskRecord[]; nextCursor: null } | { ok: false; status: number; error: { code: string; message: string } };
  let legacyCalls: number;
  let admitted: number;
  let fenceOpen: boolean;
  let app: Hono;

  beforeEach(async () => {
    db = new Kysely<ProjectTaskDatabase>({ dialect: (await createTestPGlite()).dialect });
    await bootstrapProjectTaskDatabase(db);
    repository = new ProjectTaskRepository(db);
    legacyResult = { ok: true, tasks: [], nextCursor: null };
    legacyCalls = 0;
    admitted = 0;
    fenceOpen = true;
    const service = new ProjectTaskService({
      repository,
      comments: new ProjectTaskCommentRepository(db),
      members: async () => [],
      projects: { getProject: async (slug: string) => ({ ok: true as const, project: { id: "proj_demo", slug } as never }) },
      legacyTasks: { listTasks: async () => { legacyCalls += 1; return legacyResult; } },
      publish: async () => {},
      admit: async (_caller, _project, write) => {
        admitted += 1;
        if (!fenceOpen) throw new Error("fenced");
        return write();
      },
    });
    app = new Hono();
    app.route("/", createProjectTaskRoutes({ service, getOwnerScope: () => OWNER }));
  });
  afterEach(async () => { await db.destroy(); });

  it("keeps creating cards at the top long after the rank space between two cards runs out", async () => {
    await repository.ensureBoard(SCOPE, "BD");
    for (let index = 0; index < 900; index += 1) {
      await repository.createTask(SCOPE, { title: `t${index}`, status: "todo", id: `task_${index}`, clientRequestId: `req_${index}`, payloadHash: "a".repeat(64) }, "user:owner");
    }
    const ranks = (await db.selectFrom("project_tasks").select(["id", "rank"]).orderBy("rank").execute());
    expect(new Set(ranks.map((row) => row.rank)).size).toBe(900);
    expect(ranks[0]?.id).toBe("task_899");
    expect(Math.max(...ranks.map((row) => row.rank.length))).toBeLessThanOrEqual(128);
  }, 60_000);

  it("gives a second move into an already-used gap its own position (stale neighbours)", async () => {
    await repository.ensureBoard(SCOPE, "BD");
    const make = (id: string, status: "todo" | "backlog") => repository.createTask(SCOPE, { title: id, status, id, clientRequestId: `req_${id}`, payloadHash: "a".repeat(64) }, "user:owner");
    await make("task_b", "todo");
    await make("task_a", "todo");
    await make("task_x", "backlog");
    await make("task_y", "backlog");
    // Both clients saw the same neighbours; the board lock serializes them on Postgres, and the
    // second must then land next to the first instead of reusing its rank.
    for (const id of ["task_x", "task_y"]) {
      await repository.moveTask(SCOPE, id, { status: "todo", afterTaskId: "task_a", beforeTaskId: "task_b" }, "user:owner");
    }
    const ranks = (await db.selectFrom("project_tasks").select("rank").where("status", "=", "todo").execute()).map((row) => row.rank);
    expect(new Set(ranks).size).toBe(4);
  });

  it("does not mark a failed legacy import as done, and retries it on the next open", async () => {
    legacyResult = { ok: false, status: 503, error: { code: "unavailable", message: "x" } };
    const failed = await app.request("/api/projects/demo/tasks");
    expect(failed.status).toBe(503);
    expect(ProjectTaskErrorSchema.parse(await failed.json()).error.code).toBe("board_unavailable");
    legacyResult = { ok: true, nextCursor: null, tasks: [{
      id: "task_old", projectSlug: "demo", title: "Old", status: "todo", priority: "low", order: 0, previewIds: [],
      createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
    }] };
    const retried = await app.request("/api/projects/demo/tasks");
    expect(retried.status).toBe(200);
    expect(((await retried.json()) as { tasks: Array<{ id: string }> }).tasks.map((task) => task.id)).toEqual(["task_old"]);
    expect(legacyCalls).toBe(2);
  });

  it("prepares the board behind the project fence, even for a read, and writes nothing when fenced", async () => {
    fenceOpen = false;
    expect((await app.request("/api/projects/demo/tasks")).status).toBe(503);
    expect(await db.selectFrom("project_board_settings").selectAll().execute()).toEqual([]);
    fenceOpen = true;
    expect((await app.request("/api/projects/demo/tasks")).status).toBe(200);
    expect((await app.request("/api/projects/demo/tasks")).status).toBe(200);
    expect(admitted).toBe(2);
  });


  // Fault detected: delete did not take the board lock that parent checks use, so a
  // concurrent create could keep a deleted task as its parent.
  it("deletes under the board lock that parent checks use", async () => {
    await repository.ensureBoard(SCOPE, "BD");
    const parent = await repository.createTask(SCOPE, { id: "task_parent", title: "Parent", clientRequestId: "req_parent", payloadHash: "0".repeat(64) }, "user:user_owner");
    const lock = vi.spyOn(ProjectTaskRepository.prototype as unknown as { lockBoard(): Promise<void> }, "lockBoard");
    await repository.deleteTask(SCOPE, parent.row.id, "user:user_owner");
    expect(lock).toHaveBeenCalledTimes(1);
    lock.mockRestore();
  });

  // Fault detected: a retried restore into the board's last free slot hit the task limit
  // before seeing the task was already restored, so a lost response turned into a 409.
  it("answers a retried restore at the task limit with the restored task", async () => {
    await repository.ensureBoard(SCOPE, "BD");
    const { row } = await repository.createTask(SCOPE, { id: "task_kept", title: "Kept", clientRequestId: "req_kept", payloadHash: "0".repeat(64) }, "user:user_owner");
    await repository.setArchived(SCOPE, row.id, true, "user:user_owner");
    const at = new Date();
    const filler = spreadRanks(TASK_LIMITS.tasksPerProject - 1).map((rank, index) => ({
      owner_id: SCOPE.ownerId, id: `task_fill${index}`, project_id: SCOPE.projectId, number: index + 10, title: "Fill", description: "",
      status: "backlog", priority: "none", rank, assignee: null, labels: [], parent_task_id: null,
      due_at: null, worktree_id: null, branch: null, pr_number: null, legacy_session_id: null, comment_count: 0,
      created_by: "user:user_owner", created_at: at, updated_at: at, revision: 1, archived_at: null, deleted_at: null,
    }));
    for (let index = 0; index < filler.length; index += 500) await db.insertInto("project_tasks").values(filler.slice(index, index + 500)).execute();
    expect((await repository.setArchived(SCOPE, row.id, false, "user:user_owner")).changed).toBe(true);
    expect(await repository.setArchived(SCOPE, row.id, false, "user:user_owner")).toMatchObject({ changed: false, row: { archived_at: null } });
  }, 60_000);

  // Fault detected: the route held the project's write admission while preparing the board
  // asked for it again, so a first write on a shared project waited on itself forever.
  it("prepares a new board inside a write that already holds the project's admission", async () => {
    let held = false;
    const waiting: Array<() => void> = [];
    const fence = {
      async withLegacyAdmission<T>(_input: unknown, operation: () => Promise<T>): Promise<T> {
        while (held) await new Promise<void>((resolve) => waiting.push(resolve));
        held = true;
        try { return await operation(); } finally { held = false; waiting.shift()?.(); }
      },
    };
    const admit = createProjectTaskAdmission(fence as never);
    const fenced = new ProjectTaskService({
      repository, comments: new ProjectTaskCommentRepository(db), members: async () => [],
      projects: { getProject: async (slug: string) => ({ ok: true as const, project: { id: "proj_demo", slug } as never }) },
      legacyTasks: { listTasks: async () => ({ ok: true as const, tasks: [], nextCursor: null }) },
      publish: async () => {},
      admit: (caller, project, write) => admit(caller, project.id, write),
    });
    const fencedApp = new Hono();
    fencedApp.route("/", createProjectTaskRoutes({ service: fenced, getOwnerScope: () => OWNER, projectOperationAdmission: fence as never }));
    const response = await Promise.race([
      fencedApp.request("/api/projects/board-demo/tasks", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "First", clientRequestId: "req_first" }),
      }),
      new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 2_000)),
    ]);
    expect(response).not.toBe("hung");
    expect((response as Response).status).toBe(201);
  });
});
