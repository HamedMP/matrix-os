import { afterEach, beforeEach, expect, it } from "vitest";
import { Hono } from "hono";
import { sql, type Kysely } from "kysely";
import { bootstrapCollaborationDatabase, type OwnerCollaborationDatabase } from "../../../packages/gateway/src/collaboration/database.js";
import { createProjectInheritanceResolver } from "../../../packages/gateway/src/collaboration/project-inheritance.js";
import { reconcileProjectMembershipAtPublication } from "../../../packages/gateway/src/collaboration/project-membership-transition.js";
import { MATRIX_MCP_RUN_CONTEXT_KEY } from "../../../packages/gateway/src/chat/matrix-mcp-launch.js";
import { createChatMemoryContextSource } from "../../../packages/gateway/src/memory/context-builder.js";
import { MemoryLearningService } from "../../../packages/gateway/src/memory/learning.js";
import { createMemoryLearningRoutes } from "../../../packages/gateway/src/memory/memory-learning-routes.js";
import { createMemoryPort } from "../../../packages/gateway/src/memory/port.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { createWs5TestApp, seedChatMessages } from "./ws5-test-app.js";

const ownerId = "user_ws5_owner";
const chatId = "chat_publish_live";
const runId = "run_publish_live";
const scopeId = "10000000-0000-4000-8000-000000000c44";
const runtimeId = "vps:ws5_publish_test";
const at = "2026-12-08T00:00:00.000Z";
const env = { MATRIX_FLAGS: "all" };
const source = { kind: "chat" as const, label: "x" };
let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let memory: MemoryRepository;
let collaboration: Kysely<OwnerCollaborationDatabase>;

beforeEach(async () => {
  h = await createWs5TestApp();
  memory = new MemoryRepository(h.fixture.db as never);
  collaboration = h.fixture.db as unknown as Kysely<OwnerCollaborationDatabase>;
  await bootstrapCollaborationDatabase(collaboration as never);
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_publish_live", title: "Budget planning" });
  await seedChatMessages(h.fixture.db, chatId, 2);
  await sql`UPDATE chat_messages SET search_text = 'Remember that I prefer short answers.' WHERE chat_id = ${chatId} AND seq = 1`.execute(h.fixture.db);
  await h.fixture.db.insertInto("chat_runs").values({
    id: runId, chat_id: chatId, turn_id: `cturn_seed_${chatId.slice(5)}_1`, client_request_id: "req_run_publish", attempt: 1,
    driver_kind: "claude-code", instance_id: "inst_claude", selection: sql`'{"instanceId":"inst_claude","model":"claude-opus-5"}'::jsonb`,
    interaction_mode: "default", permission_mode: "supervised", status: "running", history_boundary_seq: 0,
    capability_snapshot: sql`'{}'::jsonb`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  } as never).execute();
  await collaboration.insertInto("collaboration_scopes").values({
    id: scopeId, owner_type: "personal", owner_id: ownerId, organization_id: "org_ws5_publish",
    kind: "project", resource_id: "project_ws5_publish", parent_scope_id: null, membership_mode: "direct",
    lifecycle: "preparing", revision: 1, auth_epoch: 1, authority_runtime_id: runtimeId, authority_generation: 1,
    created_at: at, updated_at: at, deleted_at: null,
  } as never).execute();
  await createProjectInheritanceResolver({ db: collaboration }).bindOwnedResource({ projectScopeId: scopeId, ownerId,
    kind: "chat", resourceId: chatId, authorityRuntimeId: runtimeId, authorityGeneration: 1, revision: 1, readiness: "ready" });
});
afterEach(async () => { await h?.destroy(); });

/** The real project publication step: every chat of the project becomes shared through its inherited scope. */
function publish() {
  return collaboration.transaction().execute(async (trx) => {
    await trx.selectFrom("collaboration_scopes").select("id").where("id", "=", scopeId).forUpdate().executeTakeFirstOrThrow();
    await reconcileProjectMembershipAtPublication(trx, { projectScopeId: scopeId, ownerType: "personal", ownerId,
      requestedBy: ownerId, destinationAuthorityRuntimeId: runtimeId, destinationAuthorityGeneration: 1, now: new Date(at),
      createEventId: () => "60000000-0000-4000-8000-000000000c44" });
    await trx.updateTable("collaboration_scopes").set({ lifecycle: "shared" }).where("id", "=", scopeId).execute();
  });
}
const finishRun = () => sql`UPDATE chat_runs SET status = 'completed' WHERE id = ${runId}`.execute(h.fixture.db);
const fenced = async () => {
  await expect(publish()).rejects.toMatchObject({ name: "ProjectMembershipTransitionError", code: "conflict" });
  expect((await collaboration.selectFrom("collaboration_scopes").select("lifecycle").where("id", "=", scopeId).executeTakeFirstOrThrow()).lifecycle).toBe("preparing");
};
const received = async () => (await sql<{ received: boolean }>`SELECT received_private_memory AS received FROM chat_runs
  WHERE id = ${runId}`.execute(h.fixture.db)).rows[0]?.received;

type Grant = { runId: string; scope: string; chatId?: string };
/** The memory tools as a live run reaches them: a chat grant names the canonical run, a Core grant its chat. */
function runTools(grant: Grant = { runId, scope: "chat_call" }) {
  const app = new Hono();
  app.use("*", async (c, next) => { c.set(MATRIX_MCP_RUN_CONTEXT_KEY as never, { actorId: ownerId, ...grant } as never); await next(); });
  app.route("/", createMemoryLearningRoutes({ learning: new MemoryLearningService(h.chats, memory, env),
    port: createMemoryPort(memory), getPrincipal: () => ({ source: "jwt", userId: ownerId }), env }));
  return async (path: string, body: unknown) => (await app.request(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  })).json() as Promise<Record<string, unknown> & { memories?: Array<{ content: string }> }>;
}
const recalled = async (grant?: Grant, body: unknown = {}) => ((await runTools(grant)("/api/memory/recall", body)).memories ?? [])
  .map((item) => item.content).sort();
/** The prompt memories the live run is dispatched with. */
const dispatched = async (id = runId) => ((await createChatMemoryContextSource(h.fixture.db as never, env)
  .forRun(h.owner(), { chatId, runId: id }))?.memory.items ?? []).map((item) => item.content).sort();

// Fault: a run that started privately keeps reading private memories after its project is published, because only
// the chat's own sharing column is checked and a published project shares the chat through its scope instead.
it("stops a chat run from recalling or saving private memory once its project is published", async () => {
  await memory.remember(h.owner(), { content: "Salary is 90k", kind: "fact", scope: "private", source, state: "active" });
  await memory.remember(h.owner(), { content: "Prefers metric units", kind: "preference", source, state: "active" });
  const tools = runTools();
  const contents = async () => (await tools("/api/memory/recall", {})).memories!.map((item) => item.content).sort();
  expect(await contents()).toEqual(["Prefers metric units", "Salary is 90k"]);
  await finishRun();
  await publish();
  expect((await h.fixture.db.selectFrom("chats").select("collaboration").where("id", "=", chatId).executeTakeFirstOrThrow()).collaboration).toBeNull();
  // A run admitted after publication: live, never fenced, never given private memory.
  await sql`UPDATE chat_runs SET status = 'running' WHERE id = ${runId}`.execute(h.fixture.db);
  await sql`UPDATE chat_runs SET received_private_memory = false WHERE id = ${runId}`.execute(h.fixture.db);
  expect(await contents()).toEqual(["Prefers metric units"]);
  expect((await tools("/api/memory/recall", { query: "salary" })).memories).toEqual([]);
  // A shared chat never teaches Matrix about its owner either.
  expect(await tools("/api/memory/remember", { content: "I prefer short answers", kind: "preference" })).toMatchObject({ stored: false, reason: "shared_chat" });
  // The same answer for a run dispatched after publication.
  expect(await dispatched()).toEqual(["Prefers metric units"]);
  expect(await received()).toBe(false);
});

// Fault: the project is published while a private run is still working, so private facts already in that run's
// prompt, or recalled a moment earlier, land in a reply the new collaborators can read.
it.each([
  ["its prompt", () => dispatched()],
  ["memory_recall", () => recalled()],
  ["a chat-bound Core grant's memory_recall", () => recalled({ runId: "turn_codex_native", scope: "call", chatId })],
] as const)("refuses to publish while a live run holds private memory from %s", async (_via, receive) => {
  await memory.remember(h.owner(), { content: "Salary is 90k", kind: "fact", scope: "private", source, state: "active" });
  expect(await receive()).toEqual(["Salary is 90k"]);
  expect(await received()).toBe(true);
  await fenced();
  await finishRun();
  await expect(publish()).resolves.toBeUndefined();
});

// Fault: forgetting the private memory mid-run reopens publication although the live run already holds its text.
it("keeps the fence after the private memory the run received is forgotten, even once its row is gone", async () => {
  await memory.remember(h.owner(), { content: "Prefers metric units", kind: "preference", source, state: "active" });
  const secret = await memory.remember(h.owner(), { content: "Salary is 90k", kind: "fact", scope: "private", source, state: "active" });
  expect(await dispatched()).toEqual(["Prefers metric units", "Salary is 90k"]);
  await memory.forget(h.owner(), secret.item.id, { baseRevision: secret.item.revision, suppress: false, clientRequestId: "req_forget_secret" });
  await fenced();
  await sql`DELETE FROM memory_items WHERE id = ${secret.item.id}`.execute(h.fixture.db);
  await fenced();
  await finishRun();
  await expect(publish()).resolves.toBeUndefined();
});

// Fault: the fence compares the edit's timestamp with the run's. An edit whose transaction began before the run was
// admitted commits after the run read the private text, with a timestamp older than the run, and the fence misses it.
it("keeps the fence when a received private memory is edited out of Private, whatever the timestamps say", async () => {
  const secret = await memory.remember(h.owner(), { content: "Salary is 90k", kind: "fact", scope: "private", source, state: "active" });
  expect(await recalled()).toEqual(["Salary is 90k"]);
  await memory.update(h.owner(), secret.item.id, { baseRevision: secret.item.revision, content: "Works in finance", scope: "everywhere" });
  await sql`UPDATE memory_items SET updated_at = now() - interval '1 hour' WHERE id = ${secret.item.id}`.execute(h.fixture.db);
  await sql`UPDATE chat_runs SET created_at = now() + interval '1 minute', started_at = now() + interval '1 minute' WHERE id = ${runId}`.execute(h.fixture.db);
  await fenced();
  await finishRun();
  await expect(publish()).resolves.toBeUndefined();
});

// Fault: every live run fences publication while the owner has any private memory, so a run that never saw one
// blocks sharing for as long as it runs.
it("does not fence a live run that never received private memory", async () => {
  await memory.remember(h.owner(), { content: "Salary is 90k", kind: "fact", scope: "private", source, state: "active" });
  await memory.remember(h.owner(), { content: "Prefers metric units", kind: "preference", source, state: "active" });
  // A recall whose results hold no private memory does not mark the run.
  expect(await recalled(undefined, { query: "metric" })).toEqual(["Prefers metric units"]);
  expect(await received()).toBe(false);
  await expect(publish()).resolves.toBeUndefined();
});

// Fault: a run that is no longer live (or a grant naming a run of another chat) still receives private memory, which
// no fence covers.
it("gives private memory only to a live run of the chat", async () => {
  await memory.remember(h.owner(), { content: "Salary is 90k", kind: "fact", scope: "private", source, state: "active" });
  await memory.remember(h.owner(), { content: "Prefers metric units", kind: "preference", source, state: "active" });
  await finishRun();
  expect(await recalled()).toEqual(["Prefers metric units"]);
  expect(await recalled({ runId: "turn_codex_native", scope: "call", chatId })).toEqual(["Prefers metric units"]);
  expect(await dispatched()).toEqual(["Prefers metric units"]);
  expect(await dispatched("run_unknown")).toEqual(["Prefers metric units"]);
  expect(await received()).toBe(false);
});
