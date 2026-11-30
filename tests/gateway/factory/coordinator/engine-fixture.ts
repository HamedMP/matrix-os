/**
 * A coordinator built from the stage-engine modules directly (no routes), on a
 * PGlite owner database with the shipped factory template and roles.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely } from "kysely";
import type { FactoryRelayMessage, FactoryRelayMessageOf, StageEventBody } from "@matrix-os/contracts/factory";
import type { TaskPriority, TaskStatus } from "@matrix-os/contracts/project-tasks";
import { createTestPGlite } from "../../../helpers/pglite-test-helper.js";
import { bootstrapProjectTaskDatabase, type ProjectTaskDatabase } from "../../../../packages/gateway/src/project-tasks/database.js";
import { ProjectTaskCommentRepository } from "../../../../packages/gateway/src/project-tasks/comments.js";
import { ProjectTaskRepository } from "../../../../packages/gateway/src/project-tasks/repository.js";
import { bootstrapFactoryDatabase, type FactoryDatabase } from "../../../../packages/gateway/src/factory/store/database.js";
import { FactoryRepository } from "../../../../packages/gateway/src/factory/store/repository.js";
import { createFactoryRegistry, type FactoryRegistry } from "../../../../packages/gateway/src/factory/files/registry.js";
import type { FactoryRelay, FactoryRelayResult } from "../../../../packages/gateway/src/factory/relay/types.js";
import { createCardAutomation } from "../../../../packages/gateway/src/factory/coordinator/automation.js";
import { createRepositoryBoardPort } from "../../../../packages/gateway/src/factory/coordinator/board.js";
import { createFactoryClaims } from "../../../../packages/gateway/src/factory/coordinator/claims.js";
import { createFactoryCommands } from "../../../../packages/gateway/src/factory/coordinator/commands.js";
import { defaultNewId, type CoordinatorContext } from "../../../../packages/gateway/src/factory/coordinator/context.js";
import { FactoryEngine } from "../../../../packages/gateway/src/factory/coordinator/engine.js";
import { createFactoryEventHub } from "../../../../packages/gateway/src/factory/coordinator/events.js";
import { createFactoryReconciler } from "../../../../packages/gateway/src/factory/coordinator/reconcile.js";
import { createRunLock } from "../../../../packages/gateway/src/factory/coordinator/run-lock.js";
import { createShipPoller } from "../../../../packages/gateway/src/factory/coordinator/ship.js";
import { createStageEventHandler } from "../../../../packages/gateway/src/factory/coordinator/stage-events.js";
import { createStoreThreadsPort } from "../../../../packages/gateway/src/factory/coordinator/threads-port.js";
import type { FactoryGithubReader, FactoryPullRequestCommit, FactoryPullRequestState } from "../../../../packages/gateway/src/factory/coordinator/types.js";

export const OWNER_ID = "user_owner";
export const PROJECT_ID = "proj_demo";
export const SCOPE = { ownerId: OWNER_ID, projectId: PROJECT_ID };
const SHIPPED = join(import.meta.dirname, "../../../../home/agents/roles");
const TEMPLATE = join(import.meta.dirname, "../../../../home/agents/factories/_template.yaml");

export interface TestRelay extends FactoryRelay {
  sent: Array<{ slot: string; message: FactoryRelayMessage }>;
  reply: (slot: string, message: FactoryRelayMessage) => FactoryRelayResult;
  ofType<T extends FactoryRelayMessage["type"]>(type: T): Array<FactoryRelayMessageOf<T>>;
}

export function engineFactoryYaml(template: string, edits: Array<[string, string]> = []): string {
  let yaml = template.replace("requireCi: true", "requireCi: false");
  for (const [from, to] of edits) {
    if (!yaml.includes(from)) throw new Error(`factory edit not found: ${from}`);
    yaml = yaml.replace(from, to);
  }
  return yaml;
}

export async function createEngineFixture(options: { yaml?: (template: string) => string } = {}) {
  const db = new Kysely<FactoryDatabase>({ dialect: (await createTestPGlite()).dialect });
  const taskDb = db as unknown as Kysely<ProjectTaskDatabase>;
  await bootstrapProjectTaskDatabase(taskDb);
  await bootstrapFactoryDatabase(db);
  const clock = { now: new Date("2026-11-29T10:00:00.000Z") };
  const now = () => clock.now;
  const tasks = new ProjectTaskRepository(taskDb);
  const comments = new ProjectTaskCommentRepository(taskDb, now);
  await tasks.ensureBoard(SCOPE, "MOS");
  const store = new FactoryRepository(db, { now });
  const home = await mkdtemp(join(tmpdir(), "factory-engine-"));
  const registry: FactoryRegistry = createFactoryRegistry({ homePath: home, store, shippedRolesDir: SHIPPED, log: () => undefined });
  const template = await readFile(TEMPLATE, "utf8");
  await registry.saveFactory("matrix-os", (options.yaml ?? ((t) => engineFactoryYaml(t)))(template), { message: "Create", author: "user:user_owner" });
  await registry.getRole("engineer");
  await registry.getRole("reviewer");
  const relay: TestRelay = {
    sent: [],
    reply: () => ({ status: 202 }),
    async send(slot, message) {
      relay.sent.push({ slot, message: JSON.parse(JSON.stringify(message)) as FactoryRelayMessage });
      return relay.reply(slot, message);
    },
    ofType: (type) => relay.sent.filter((entry) => entry.message.type === type).map((entry) => entry.message) as never,
  };
  const github: FactoryGithubReader & { prs: Map<number, FactoryPullRequestState>; commitList: Map<number, FactoryPullRequestCommit[]> } = {
    appLogins: ["matrix-factory[bot]"],
    prs: new Map(),
    commitList: new Map(),
    async pullRequest(_repo, number) { return github.prs.get(number) ?? null; },
    async commits(_repo, number) { return github.commitList.get(number) ?? []; },
  };
  const board = createRepositoryBoardPort({
    ownerId: OWNER_ID, repository: tasks, comments,
    projects: {
      async getProject(slug) {
        return slug === "matrix-os" ? { ok: true as const, project: { id: PROJECT_ID, slug } } : { ok: false as const, status: 404, error: { code: "not_found" } };
      },
    },
  });
  const events = createFactoryEventHub({ log: () => undefined });
  const ctx: CoordinatorContext = {
    ownerId: OWNER_ID, store, registry, relay, board, threads: createStoreThreadsPort({ store, events, now }), github,
    events, now, newId: defaultNewId, log: () => undefined, runUrl: () => null, runLock: createRunLock(),
  };
  const engine = new FactoryEngine(ctx);
  const ship = createShipPoller(ctx, engine);
  const automation = createCardAutomation(ctx, engine, ship);
  const claims = createFactoryClaims(ctx, engine);
  const commands = createFactoryCommands(ctx, engine);
  const onStageEvent = createStageEventHandler(ctx, engine);
  const reconciler = createFactoryReconciler({ ctx, engine, automation, claims, ship });
  const seqs = new Map<string, number>();

  const fixture = {
    db, store, tasks, comments, registry, relay, github, board, ctx, engine, ship, claims, commands, reconciler, clock,
    async hire(id: string, slot: string, roles: string[]) {
      const pins = [];
      for (const roleId of roles) pins.push({ roleId, roleVersion: (await registry.getRole(roleId))!.version });
      await store.createEmployee({ id, name: slot, runtimeSlot: slot, local: false, accessSource: "own_login", status: "ready", roles: pins });
    },
    async card(id: string, cardOptions: { status?: TaskStatus; priority?: TaskPriority; description?: string } = {}) {
      await tasks.createTask(SCOPE, {
        id, title: `Card ${id}`, description: cardOptions.description ?? "Make the login page faster", status: cardOptions.status ?? "todo",
        priority: cardOptions.priority ?? "normal", assignee: "factory:matrix-os" as never,
        clientRequestId: `req_${id}`, payloadHash: "a".repeat(64),
      }, "user:user_owner");
      return id;
    },
    async emit(stageRunId: string, event: StageEventBody) {
      const row = await store.getStageRun(stageRunId);
      if (!row) throw new Error(`no stage run ${stageRunId}`);
      const seq = (seqs.get(stageRunId) ?? 0) + 1;
      seqs.set(stageRunId, seq);
      const employee = await store.getEmployee(row.employee_id!);
      return onStageEvent({
        type: "stage.event", stageRunId, runId: row.run_id, employeeId: row.employee_id!, seq, at: clock.now.toISOString(), event,
      }, { slot: employee!.runtime_slot });
    },
    async complete(stageRunId: string, result: unknown) {
      await fixture.emit(stageRunId, { kind: "accepted" });
      await fixture.emit(stageRunId, { kind: "started", terminalRef: null });
      await fixture.emit(stageRunId, { kind: "finished", result });
    },
    lastDispatch() {
      const last = relay.ofType("stage.dispatch").at(-1);
      if (!last) throw new Error("no dispatch sent");
      return last;
    },
    activeRun: (taskId: string) => store.findActiveRunForTask(taskId),
    async destroy() {
      await reconciler.stop();
      await db.destroy();
      await rm(home, { recursive: true, force: true });
    },
  };
  return fixture;
}

export type EngineFixture = Awaited<ReturnType<typeof createEngineFixture>>;

export const IMPLEMENT_DONE = { commits: 2, summary: "Implemented" };
export const REVIEW_CLEAN = { findings: [], blocking: 0 };
export const CHECKS_PASSED = { passed: true, exitCode: 0, outputTail: "ok" };
