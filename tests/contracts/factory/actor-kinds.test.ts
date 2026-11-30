import { describe, expect, it, vi } from "vitest";
import { ActorRefSchema } from "@matrix-os/contracts/project-tasks";
import { employeeActor, factoryActor, parseFactoryAssignee } from "@matrix-os/contracts/factory";
import { projectTaskToolDefinitions } from "../../../packages/kernel/src/tools/project-tasks.js";
import { boardPreferencesKey, readBoardPreferences } from "../../../packages/ui/src/project-board/board-preferences.js";
import { taskFixture } from "../fixtures/project-task.js";

const EMPLOYEE = "employee:emp_abcdef123456";

// Fault detected: a card could not be assigned to the factory or an AI Employee anywhere on the board path.
describe("factory and employee actor kinds", () => {
  it("are board actors in the contract and keep rejecting unknown kinds", () => {
    expect(ActorRefSchema.parse("factory:matrix-os")).toBe("factory:matrix-os");
    expect(ActorRefSchema.parse(EMPLOYEE)).toBe(EMPLOYEE);
    expect(ActorRefSchema.safeParse("robot:x").success).toBe(false);
    expect(factoryActor("matrix-os")).toBe("factory:matrix-os");
    expect(employeeActor("emp_abcdef123456")).toBe(EMPLOYEE);
    expect(parseFactoryAssignee("factory:matrix-os")).toEqual({ kind: "factory", factoryId: "matrix-os" });
    expect(parseFactoryAssignee(EMPLOYEE)).toEqual({ kind: "employee", employeeId: "emp_abcdef123456" });
    expect(parseFactoryAssignee("user:u1")).toBeNull();
  });

  it("are accepted as assignees by the agent board tools", async () => {
    const updateTask = vi.fn(async () => taskFixture({ revision: 4 }));
    const definitions = projectTaskToolDefinitions({
      client: { updateTask } as never,
      session: async () => ({ projectId: "proj_alpha", projectSlug: "matrix-os", taskId: "task_42" }),
    });
    const update = definitions.find((definition) => definition.name === "project_task_update")!;
    expect(update.schema.safeParse({ baseRevision: 3, assignee: "factory:matrix-os" }).success).toBe(true);
    expect(update.schema.safeParse({ baseRevision: 3, assignee: EMPLOYEE }).success).toBe(true);
    expect(update.schema.safeParse({ baseRevision: 3, assignee: "robot:x" }).success).toBe(false);
  });

  it("survive in stored board filters", () => {
    const key = boardPreferencesKey("web", "proj_alpha");
    const stored = { layout: "board", filter: { statuses: [], priorities: [], labels: [], assignees: ["factory:matrix-os", EMPLOYEE], search: "", showCanceled: false, showArchived: false } };
    const storage = { getItem: () => JSON.stringify(stored), setItem: () => undefined };
    expect(readBoardPreferences(storage, key).filter.assignees).toEqual(["factory:matrix-os", EMPLOYEE]);
  });
});
