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
import {
  createFactoryCoordinator, createPrincipalAccess, createRepositoryBoardPort,
  type FactoryCoordinator, type FactoryCoordinatorOptions,
} from "../../../../packages/gateway/src/factory/coordinator/index.js";
import type { FactoryGithubReader, FactoryPullRequestCommit, FactoryPullRequestState } from "../../../../packages/gateway/src/factory/coordinator/types.js";

export const OWNER_ID = "user_owner";
export const PROJECT_ID = "proj_demo";
export const SCOPE = { ownerId: OWNER_ID, projectId: PROJECT_ID };
const SHIPPED = join(import.meta.dirname, "../../../../home/agents/roles");
const TEMPLATE = join(import.meta.dirname, "../../../../home/agents/factories/_template.yaml");

export interface RecordingRelay extends FactoryRelay {
  sent: Array<{ slot: string; message: FactoryRelayMessage }>;
  /** Override the reply per send; default 202. */
  reply: (slot: string, message: FactoryRelayMessage) => FactoryRelayResult;
  dispatches(): Array<FactoryRelayMessageOf<"stage.dispatch"> & { slot: string }>;
  ofType<T extends FactoryRelayMessage["type"]>(type: T): Array<FactoryRelayMessageOf<T> & { slot: string }>;
}

export function createRecordingRelay(): RecordingRelay {
  const relay: RecordingRelay = {
    sent: [],
    reply: () => ({ status: 202 }),
    async send(slot, message) {
      relay.sent.push({ slot, message: JSON.parse(JSON.stringify(message)) as FactoryRelayMessage });
      return relay.reply(slot, message);
    },
    dispatches: () => relay.ofType("stage.dispatch"),
    ofType: (type) => relay.sent.filter((entry) => entry.message.type === type)
      .map((entry) => ({ ...(entry.message as never as object), slot: entry.slot })) as never,
  };
  return relay;
}

export interface FakeGithub extends FactoryGithubReader {
  prs: Map<number, FactoryPullRequestState>;
  commitList: Map<number, FactoryPullRequestCommit[]>;
}

export function createFakeGithub(): FakeGithub {
  const github: FakeGithub = {
    appLogins: ["matrix-factory[bot]"],
    prs: new Map(),
    commitList: new Map(),
    async pullRequest(_repo, number) { return github.prs.get(number) ?? null; },
    async commits(_repo, number) { return github.commitList.get(number) ?? []; },
  };
  return github;
}

export interface CoordinatorFixture {
  db: Kysely<FactoryDatabase>;
  store: FactoryRepository;
  tasks: ProjectTaskRepository;
  comments: ProjectTaskCommentRepository;
  registry: FactoryRegistry;
  relay: RecordingRelay;
  github: FakeGithub;
  coordinator: FactoryCoordinator;
  clock: { now: Date };
  template: string;
  /** Build another coordinator on the same database (a restart). */
  restart(overrides?: Partial<FactoryCoordinatorOptions>): FactoryCoordinator;
  saveFactory(yaml: string): Promise<void>;
  hire(id: string, slot: string, roles: string[]): Promise<void>;
  card(id: string, options?: { status?: TaskStatus; assignee?: string; priority?: TaskPriority }): Promise<string>;
  move(taskId: string, status: TaskStatus): Promise<void>;
  emit(stageRunId: string, event: StageEventBody): Promise<FactoryRelayResult>;
  /** accepted → started → finished(result). */
  complete(stageRunId: string, result: unknown): Promise<void>;
  activeRun(taskId: string): ReturnType<FactoryRepository["findActiveRunForTask"]>;
  destroy(): Promise<void>;
}

/** The shipped template with requireCi off (most tests do not exercise CI). */
export function factoryYaml(template: string, edits: Array<[string, string]> = []): string {
  let yaml = template.replace("requireCi: true", "requireCi: false");
  for (const [from, to] of edits) {
    if (!yaml.includes(from)) throw new Error(`factory edit not found: ${from}`);
    yaml = yaml.replace(from, to);
  }
  return yaml;
}

export async function createCoordinatorFixture(options: { yaml?: (template: string) => string; github?: boolean } = {}): Promise<CoordinatorFixture> {
  const db = new Kysely<FactoryDatabase>({ dialect: (await createTestPGlite()).dialect });
  const taskDb = db as unknown as Kysely<ProjectTaskDatabase>;
  await bootstrapProjectTaskDatabase(taskDb);
  await bootstrapFactoryDatabase(db);
  const clock = { now: new Date("2026-11-29T10:00:00.000Z") };
  const now = () => clock.now;
  const tasks = new ProjectTaskRepository(taskDb);
  const comments = new ProjectTaskCommentRepository(taskDb);
  await tasks.ensureBoard(SCOPE, "MOS");
  const store = new FactoryRepository(db, { now });
  const home = await mkdtemp(join(tmpdir(), "factory-coordinator-"));
  const registry = createFactoryRegistry({ homePath: home, store, shippedRolesDir: SHIPPED, log: () => undefined });
  const template = await readFile(TEMPLATE, "utf8");
  await registry.saveFactory("matrix-os", (options.yaml ?? ((t) => factoryYaml(t)))(template), { message: "Create", author: "user:user_owner" });
  await registry.getRole("engineer");
  await registry.getRole("reviewer");
  const relay = createRecordingRelay();
  const github = createFakeGithub();
  const board = createRepositoryBoardPort({
    ownerId: OWNER_ID, repository: tasks, comments,
    projects: {
      async getProject(slug) {
        return slug === "matrix-os" ? { ok: true as const, project: { id: PROJECT_ID, slug } } : { ok: false as const, status: 404, error: { code: "not_found" } };
      },
    },
  });
  const build = (overrides: Partial<FactoryCoordinatorOptions> = {}) => createFactoryCoordinator({
    ownerId: OWNER_ID, store, registry, relay, board, now, log: (m: string, e?: unknown) => { if (process.env.FACTORY_TEST_LOG) console.error(m, e); },
    access: createPrincipalAccess({
      ownerId: OWNER_ID,
      principal: (c) => {
        const user = c.req.header("x-test-user");
        return user ? { userId: user } : null;
      },
      memberProjects: async (userId) => (userId === "user_member" ? [PROJECT_ID] : []),
    }),
    ...(options.github === false ? {} : { github }),
    ...overrides,
  });
  const coordinator = build();
  const seqs = new Map<string, number>();
  const fixture: CoordinatorFixture = {
    db, store, tasks, comments, registry, relay, github, coordinator, clock, template,
    restart: (overrides) => build(overrides),
    async saveFactory(yaml) {
      const result = await registry.saveFactory("matrix-os", yaml, { message: "Edit", author: "user:user_owner" });
      if (!result.ok) throw new Error(`factory save failed: ${JSON.stringify(result.issues)}`);
    },
    async hire(id, slot, roles) {
      const pins = [];
      for (const roleId of roles) pins.push({ roleId, roleVersion: (await registry.getRole(roleId))!.version });
      await store.createEmployee({ id, name: slot, runtimeSlot: slot, local: false, accessSource: "own_login", status: "ready", roles: pins });
    },
    async card(id, cardOptions = {}) {
      await tasks.createTask(SCOPE, {
        id, title: `Card ${id}`, description: "Make the login page faster", status: cardOptions.status ?? "todo",
        priority: cardOptions.priority ?? "normal", assignee: (cardOptions.assignee ?? "factory:matrix-os") as never,
        clientRequestId: `req_${id}`, payloadHash: "a".repeat(64),
      }, "user:user_owner");
      return id;
    },
    async move(taskId, status) {
      await tasks.moveTask(SCOPE, taskId, { status }, "user:user_owner");
    },
    async emit(stageRunId, event) {
      const row = await store.getStageRun(stageRunId);
      if (!row) throw new Error(`no stage run ${stageRunId}`);
      const seq = (seqs.get(stageRunId) ?? 0) + 1;
      seqs.set(stageRunId, seq);
      const employee = await store.getEmployee(row.employee_id!);
      return fixture.coordinator.onStageEvent({
        type: "stage.event", stageRunId, runId: row.run_id, employeeId: row.employee_id!, seq, at: clock.now.toISOString(), event,
      }, { slot: employee!.runtime_slot });
    },
    async complete(stageRunId, result) {
      await fixture.emit(stageRunId, { kind: "accepted" });
      await fixture.emit(stageRunId, { kind: "started", terminalRef: null });
      await fixture.emit(stageRunId, { kind: "finished", result });
    },
    activeRun: (taskId) => store.findActiveRunForTask(taskId),
    async destroy() {
      await fixture.coordinator.stop();
      await db.destroy();
      await rm(home, { recursive: true, force: true });
    },
  };
  return fixture;
}

/** The newest dispatch, failing loudly when there is none. */
export function lastDispatch(fx: CoordinatorFixture) {
  const all = fx.relay.dispatches();
  const last = all.at(-1);
  if (!last) throw new Error("no dispatch sent");
  return last;
}

export const IMPLEMENT_DONE = { commits: 2, summary: "Implemented" };
export const REVIEW_CLEAN = { findings: [], blocking: 0 };
export const CHECKS_PASSED = { passed: true, exitCode: 0, outputTail: "ok" };
