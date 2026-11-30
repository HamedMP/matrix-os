import { Kysely } from "kysely";
import { createTestPGlite } from "../../../helpers/pglite-test-helper.js";
import { bootstrapProjectTaskDatabase, type ProjectTaskDatabase } from "../../../../packages/gateway/src/project-tasks/database.js";
import { ProjectTaskRepository } from "../../../../packages/gateway/src/project-tasks/repository.js";
import { bootstrapFactoryDatabase, type FactoryDatabase } from "../../../../packages/gateway/src/factory/store/database.js";
import { FactoryRepository } from "../../../../packages/gateway/src/factory/store/repository.js";

export const OWNER_ID = "user_owner";
export const SCOPE = { ownerId: OWNER_ID, projectId: "proj_demo" };

export interface FactoryStoreFixture {
  db: Kysely<FactoryDatabase>;
  store: FactoryRepository;
  tasks: ProjectTaskRepository;
  /** A card in `todo` assigned to the factory; returns its id and revision. */
  card(id: string, status?: "todo" | "backlog" | "in_progress"): Promise<{ id: string; revision: number }>;
  destroy(): Promise<void>;
}

export async function createFactoryStoreFixture(now?: () => Date): Promise<FactoryStoreFixture> {
  const db = new Kysely<FactoryDatabase>({ dialect: (await createTestPGlite()).dialect });
  const taskDb = db as unknown as Kysely<ProjectTaskDatabase>;
  await bootstrapProjectTaskDatabase(taskDb);
  await bootstrapFactoryDatabase(db);
  const tasks = new ProjectTaskRepository(taskDb);
  await tasks.ensureBoard(SCOPE, "MOS");
  return {
    db, tasks, store: new FactoryRepository(db, now ? { now } : {}),
    async card(id, status = "todo") {
      const { row } = await tasks.createTask(SCOPE, {
        id, title: `Card ${id}`, status, assignee: "factory:matrix-os", clientRequestId: `req_${id}`, payloadHash: "a".repeat(64),
      }, "user:user_owner");
      return { id, revision: Number(row.revision) };
    },
    destroy: () => db.destroy(),
  };
}

export const claimInput = (taskId: string, cardRevision: number, runId: string) => ({
  ownerId: OWNER_ID, taskId, cardRevision, runId, projectId: SCOPE.projectId, taskKey: "MOS-1", title: "Fix login",
  factoryId: "matrix-os", factoryVersion: 1, source: "board" as const,
});

export const employeeInput = (id: string, slot: string) => ({
  id, name: `Employee ${slot}`, runtimeSlot: slot, local: false, accessSource: "own_login" as const, status: "ready" as const,
  roles: [{ roleId: "engineer", roleVersion: 1 }],
});
