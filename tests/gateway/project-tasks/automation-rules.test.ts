import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Kysely } from "kysely";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { bootstrapProjectTaskDatabase, type ProjectTaskDatabase } from "../../../packages/gateway/src/project-tasks/database.js";
import { ProjectTaskRepository } from "../../../packages/gateway/src/project-tasks/repository.js";
import { TaskAutomationRules, applyAutomationMove } from "../../../packages/gateway/src/project-tasks/automation-rules.js";

const SCOPE = { ownerId: "user_owner", projectId: "proj_demo" };
let db: Kysely<ProjectTaskDatabase>;
let tasks: ProjectTaskRepository;

beforeEach(async () => {
  db = new Kysely<ProjectTaskDatabase>({ dialect: (await createTestPGlite()).dialect });
  await bootstrapProjectTaskDatabase(db);
  tasks = new ProjectTaskRepository(db);
  await tasks.ensureBoard(SCOPE, "MOS");
});
afterEach(async () => { await db.destroy(); });

async function card(id: string, status: "todo" | "in_progress" | "done" = "todo") {
  await tasks.createTask(SCOPE, { id, title: id, status, clientRequestId: `req_${id}`, payloadHash: "a".repeat(64) }, "user:user_owner");
}

const START = { id: "factory.start", label: "Factory started work", actorKinds: ["factory"] as const, from: ["backlog", "todo"] as const, to: "in_progress" as const };

describe("task automation rules", () => {
  it("registers rules once and refuses an unknown or duplicate rule", () => {
    const rules = new TaskAutomationRules();
    rules.register(START);
    expect(rules.get("factory.start")).toEqual(START);
    expect(() => rules.register(START)).toThrow(/already registered/);
    expect(() => rules.register({ ...START, id: "Bad Id" })).toThrow();
    expect(rules.get("factory.unknown")).toBeUndefined();
    expect(rules.list().map((rule) => rule.id)).toEqual(["factory.start"]);
  });

  // Fault detected: factory moves were recorded as a person's move, so the board did not show them as automation.
  it("moves a card through a registered rule with the automation actor and an automation activity row", async () => {
    await card("task_a");
    const result = await applyAutomationMove(db, SCOPE, "task_a", START, "factory:matrix-os");
    expect(result).toMatchObject({ moved: true, row: { status: "in_progress" } });
    const { rows } = await tasks.listActivity(SCOPE, "task_a", 0, 50);
    expect(rows.at(-1)).toMatchObject({ actor: "factory:matrix-os", kind: "moved", summary: "Automation · To do → In progress" });
  });

  // Fault detected: automation overrode a person's later move (2699: a person's move always wins).
  it("leaves a card alone when it is not in a status the rule moves from", async () => {
    await card("task_b", "done");
    expect(await applyAutomationMove(db, SCOPE, "task_b", START, "factory:matrix-os")).toMatchObject({ moved: false, row: { status: "done" } });
    expect((await tasks.getTask(SCOPE, "task_b"))?.status).toBe("done");
  });

  it("refuses an actor the rule was not registered for", async () => {
    await card("task_c");
    await expect(applyAutomationMove(db, SCOPE, "task_c", START, "user:user_owner")).rejects.toThrow(/actor/);
    expect((await tasks.getTask(SCOPE, "task_c"))?.status).toBe("todo");
  });

  // Fault detected: automation moves threw rank_exhausted where a person's move rebalances the column.
  it("rebalances the target column when the top has no rank room left", async () => {
    await card("task_d", "in_progress");
    await card("task_e");
    await db.updateTable("project_tasks").set({ rank: `${"0".repeat(127)}1` }).where("id", "=", "task_d").execute();
    expect(await applyAutomationMove(db, SCOPE, "task_e", START, "factory:matrix-os")).toMatchObject({ moved: true });
  });

  it("returns null for a missing card", async () => {
    expect(await applyAutomationMove(db, SCOPE, "task_missing", START, "factory:matrix-os")).toBeNull();
  });
});
