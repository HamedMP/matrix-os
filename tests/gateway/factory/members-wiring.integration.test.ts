/**
 * Project members through the gateway's factory wiring (spec 2730 "Who can do
 * what" and "Auth matrix"): the coordinator's access port, the status role
 * Control Tower uses to hide owner-only actions, and owner-only routes.
 *
 * Faults this detects: the wiring still binding "only the owner is a member"
 * (members of a shared project get nothing), strangers learning the factory
 * exists, and members reaching owner-only routes.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CollaborationCapabilityAction } from "@matrix-os/contracts";
import { createTestPGlite } from "../../helpers/pglite-test-helper.js";
import { bootstrapProjectTaskDatabase, type ProjectTaskDatabase } from "../../../packages/gateway/src/project-tasks/database.js";
import { ProjectTaskRepository } from "../../../packages/gateway/src/project-tasks/repository.js";
import { bootstrapFactoryDatabase, type FactoryDatabase } from "../../../packages/gateway/src/factory/store/database.js";
import { FactoryRepository } from "../../../packages/gateway/src/factory/store/repository.js";
import { createFactoryWiring, type FactoryWiring } from "../../../packages/gateway/src/server/factory-services.js";
import { slackMembership } from "../../../packages/gateway/src/server/factory-channel-adapters.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { bootstrapChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { bootstrapCollaborationDatabase } from "../../../packages/gateway/src/collaboration/database.js";
import { CollaborationRepository } from "../../../packages/gateway/src/collaboration/repository.js";

const OWNER = "user_owner";
const MEMBER = "user_member";
const STRANGER = "user_stranger";
const SHARED = "proj_shared";
const OTHER = "proj_other";
const SCOPE_ID = "10000000-0000-4000-8000-0000000000aa";

describe("factory members through the gateway wiring", () => {
  let db: Kysely<FactoryDatabase>;
  let home: string;
  let wiring: FactoryWiring;
  let app: Hono;
  let store: FactoryRepository;
  let tasks: ProjectTaskRepository;
  let running: Awaited<ReturnType<FactoryWiring["start"]>>;

  beforeEach(async () => {
    db = new Kysely<FactoryDatabase>({ dialect: (await createTestPGlite()).dialect });
    await bootstrapProjectTaskDatabase(db as unknown as Kysely<ProjectTaskDatabase>);
    await bootstrapFactoryDatabase(db);
    await bootstrapChatDatabase(db as never);
    await bootstrapCollaborationDatabase(db as never);
    await new CollaborationRepository(db as never).createDirectScope({
      scopeId: SCOPE_ID, organizationId: "org_team", ownerId: OWNER, kind: "project", resourceId: SHARED, authorityRuntimeId: "runtime_owner",
    });
    await db.updateTable("collaboration_scopes" as never).set({ lifecycle: "shared" } as never).execute();
    tasks = new ProjectTaskRepository(db as unknown as Kysely<ProjectTaskDatabase>);
    store = new FactoryRepository(db);
    for (const projectId of [SHARED, OTHER]) {
      const scope = { ownerId: OWNER, projectId };
      await tasks.ensureBoard(scope, projectId === SHARED ? "SHR" : "OTH");
      await tasks.createTask(scope, {
        id: `task_${projectId}`, title: "Card", description: "", status: "todo", priority: "normal", assignee: null,
        clientRequestId: `req_${projectId}`, payloadHash: "a".repeat(64),
      }, "user:user_owner");
      const card = (await tasks.getTask(scope, `task_${projectId}`))!;
      await store.claimRun({
        ownerId: OWNER, taskId: card.id, cardRevision: Number(card.revision), runId: `run_${projectId.slice(5)}0001`, projectId,
        taskKey: null, title: "Card", factoryId: "matrix-os", factoryVersion: 1, source: "board", status: "paused",
      });
    }
    home = await mkdtemp(join(tmpdir(), "factory-members-"));
    app = new Hono();
    app.use("*", async (c, next) => {
      markAuthContextReady(c);
      setPlatformVerifiedPrincipal(c, c.req.header("x-test-user") ?? OWNER);
      await next();
    });
    wiring = createFactoryWiring();
    running = await wiring.start({
      app, homePath: home, env: { NODE_ENV: "production" }, ownerId: OWNER, store, db, projectTasks: tasks,
      projects: { async getProject(slug) { return { ok: true as const, project: { id: slug === "shared" ? SHARED : OTHER, slug } }; } },
      taskService: null, chatRepository: null, terminalAgents: null,
      terminalRuntime: { listWorkspaces: async () => [], terminateTab: async () => undefined },
      collaboration: {
        db: db as never,
        // Spec 2689's evaluator decides; here only MEMBER is a current organization member.
        decide: async ({ actorId }) => ({ actions: new Set<CollaborationCapabilityAction>(actorId === MEMBER ? ["chat.read", "ai.submit"] : []) }),
      },
    });
  });

  afterEach(async () => {
    await wiring.close();
    await db.destroy();
    await rm(home, { recursive: true, force: true });
  });

  const get = (path: string, user: string) => app.request(`/api/factory${path}`, { headers: { "x-test-user": user } });

  it("reports each caller's role so Control Tower can hide owner-only actions", async () => {
    expect(await (await get("/status", OWNER)).json()).toMatchObject({ role: "owner" });
    expect(await (await get("/status", MEMBER)).json()).toMatchObject({ role: "member" });
    const stranger = await get("/status", STRANGER);
    expect(stranger.status).toBe(403);
    expect(await stranger.json()).toEqual({ error: { code: "forbidden" } });
  });

  it("shows a member the runs of the shared project only", async () => {
    const runs = await (await get("/runs", MEMBER)).json() as { runs: Array<{ id: string }> };
    expect(runs.runs.map((run) => run.id)).toEqual(["run_shared0001"]);
    expect((await get("/runs/run_shared0001", MEMBER)).status).toBe(200);
    expect((await get("/runs/run_other0001", MEMBER)).status).toBe(404);
    expect((await get("/runs/run_shared0001", STRANGER)).status).toBe(404);
    const owner = await (await get("/runs", OWNER)).json() as { runs: Array<{ id: string }> };
    expect(owner.runs).toHaveLength(2);
  });

  it("keeps owner-only routes owner-only for members", async () => {
    const response = await app.request("/api/factory/employees", {
      method: "POST", headers: { "content-type": "application/json", "x-test-user": MEMBER },
      body: JSON.stringify({ clientRequestId: "hire-member-01", name: "Ada", runtimeSlot: "ada", accessSource: "own_login", roles: [{ roleId: "engineer" }] }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: { code: "owner_only" } });
  });

  // Fault detected: manual links in Control Tower were stored but membership still ignored them, or an
  // unverified GitHub login spoke for a member.
  it("resolves members through verified GitHub links and manual Linear links", async () => {
    const directory = running.coordinator!.members.directory;
    await store.setGithubLink(MEMBER, { login: "nima-gh", permission: "write", writer: true, by: `user:${MEMBER}` });
    await store.setGithubLink(STRANGER, { login: "reader-gh", permission: "read", writer: false, by: `user:${OWNER}` });
    await store.setLinearLink(MEMBER, { organizationId: "org_lin", linearUserId: "lin-nima", displayName: "Nima", by: `user:${OWNER}` });
    expect(await directory.userForGithubLogin!("NIMA-GH")).toBe(MEMBER);
    expect(await directory.userForGithubLogin!("reader-gh")).toBeNull();
    expect(await directory.userForLinearUser!("lin-nima")).toBe(MEMBER);
    expect(await directory.userForLinearUser!("lin-other")).toBeNull();
  });

  it("lists linked accounts for members of the factory's project and refuses everyone else", async () => {
    const template = await readFile(join(import.meta.dirname, "../../../home/agents/factories/_template.yaml"), "utf8");
    const saved = await running.coordinator!.registry.saveFactory("matrix-os", template.replace("project: matrix-os", "project: shared"), {
      message: "Create", author: `user:${OWNER}`,
    });
    expect(saved.ok).toBe(true);
    const member = await get("/linked-accounts", MEMBER);
    expect(member.status).toBe(200);
    const body = await member.json() as { people: Array<{ userId: string; self: boolean; canEdit: boolean }>; platformReachable: boolean };
    expect(body.platformReachable).toBe(false);
    expect(body.people.map((person) => [person.userId, person.self, person.canEdit])).toEqual([[OWNER, false, false], [MEMBER, true, true]]);
    expect((await get("/linked-accounts", STRANGER)).status).toBe(403);
  });

  // Fault detected: a reply in a run's Slack thread was checked against the channel's current factory, so after a
  // rebind a member of the new factory's project only could stop or approve the old project's run.
  it("checks a Slack thread reply against the project of the thread's run", async () => {
    const template = await readFile(join(import.meta.dirname, "../../../home/agents/factories/_template.yaml"), "utf8");
    const registry = running.coordinator!.registry;
    expect((await registry.saveFactory("matrix-os", template.replace("project: matrix-os", "project: shared"), { message: "A", author: `user:${OWNER}` })).ok).toBe(true);
    expect(await registry.saveFactory("factory-b", template.replace("project: matrix-os", "project: other").replace(/^id: matrix-os/m, "id: factory-b"), { message: "B", author: `user:${OWNER}` })).toMatchObject({ ok: true });
    const thread = await store.createThread({ id: "thr_sharedrun0001", kind: "run", runId: "run_shared0001" });
    // MEMBER belongs to the shared project only, STRANGER to the other project only.
    const isMember = async (userId: string | null, slug: string) => (slug === "shared" ? userId === MEMBER : userId === STRANGER);
    const check = slackMembership({ store, registry, isMember });
    expect(await check({ actorId: STRANGER, factoryId: "factory-b", threadId: thread.id })).toBe(false);
    expect(await check({ actorId: MEMBER, factoryId: "factory-b", threadId: thread.id })).toBe(true);
    expect(await check({ actorId: STRANGER, factoryId: "factory-b" })).toBe(true);
  });
});
