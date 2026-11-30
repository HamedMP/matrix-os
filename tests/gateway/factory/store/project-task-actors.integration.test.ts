import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Kysely, sql } from "kysely";
import { createTestPGlite } from "../../../helpers/pglite-test-helper.js";
import {
  PROJECT_TASK_MIGRATIONS, bootstrapProjectTaskDatabase, type ProjectTaskDatabase,
} from "../../../../packages/gateway/src/project-tasks/database.js";
import { ProjectTaskRepository } from "../../../../packages/gateway/src/project-tasks/repository.js";

const SCOPE = { ownerId: "user_owner", projectId: "proj_demo" };
let db: Kysely<ProjectTaskDatabase>;

beforeEach(async () => {
  db = new Kysely<ProjectTaskDatabase>({ dialect: (await createTestPGlite()).dialect });
});
afterEach(async () => { await db.destroy(); });

// Fault detected: the owner database refused cards assigned to the factory or an employee.
describe("project task actor kinds migration", () => {
  it("applies on a v4 database that already holds tasks and lets factory actors assign, author and act", async () => {
    await bootstrapProjectTaskDatabase(db, PROJECT_TASK_MIGRATIONS.slice(0, 4));
    const tasks = new ProjectTaskRepository(db);
    await tasks.ensureBoard(SCOPE, "MOS");
    const before = await tasks.createTask(SCOPE, { id: "task_old", title: "Old card", clientRequestId: "req_old", payloadHash: "a".repeat(64), assignee: "user:user_owner" }, "user:user_owner");
    await expect(tasks.createTask(SCOPE, { id: "task_early", title: "Too early", clientRequestId: "req_early", payloadHash: "b".repeat(64), assignee: "factory:matrix-os" as never }, "user:user_owner"))
      .rejects.toThrow();

    expect((await bootstrapProjectTaskDatabase(db)).applied).toEqual([5]);
    const created = await tasks.createTask(SCOPE, { id: "task_new", title: "Factory card", clientRequestId: "req_new", payloadHash: "c".repeat(64), assignee: "factory:matrix-os" as never }, "factory:matrix-os" as never);
    expect(created.row).toMatchObject({ assignee: "factory:matrix-os", created_by: "factory:matrix-os" });
    const updated = await tasks.updateTask(SCOPE, "task_new", Number(created.row.revision), { assignee: "employee:emp_abcdef123456" as never }, "employee:emp_abcdef123456" as never);
    expect(updated.assignee).toBe("employee:emp_abcdef123456");
    expect((await tasks.getTask(SCOPE, before.row.id))!.assignee).toBe("user:user_owner");
    const actors = await db.selectFrom("project_task_activity").select("actor").where("task_id", "=", "task_new").execute();
    expect(actors.map((row) => row.actor)).toContain("employee:emp_abcdef123456");

    await expect(sql`UPDATE project_tasks SET assignee = 'robot:x' WHERE id = 'task_new'`.execute(db)).rejects.toThrow();
    expect((await bootstrapProjectTaskDatabase(db)).applied).toEqual([]);
  });
});
