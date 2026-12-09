import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql, type Kysely, type Transaction } from "kysely";
import { bootstrapCollaborationDatabase, type OwnerCollaborationDatabase } from "../../../packages/gateway/src/collaboration/database.js";
import { createProjectInheritanceResolver } from "../../../packages/gateway/src/collaboration/project-inheritance.js";
import { reconcileProjectMembershipAtPublication } from "../../../packages/gateway/src/collaboration/project-membership-transition.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { MemoryLearningService } from "../../../packages/gateway/src/memory/learning.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { createRealCollaborationTestDatabase } from "../collaboration-test-support.js";
import { seedChatMessages } from "./ws5-test-app.js";

// Real PostgreSQL, pooled connections: memory_recall and project publication really contend for the chat row lock.
const ownerId = "user_ws5_owner";
const owner = { type: "personal" as const, ownerId };
const chatId = "chat_publish_race";
const runId = "run_publish_race";
const scopeId = "10000000-0000-4000-8000-000000000c45";
const runtimeId = "vps:ws5_publish_race";
const at = "2026-12-08T00:00:00.000Z";
const source = { kind: "chat" as const, label: "x" };
let fixture: Awaited<ReturnType<typeof createRealCollaborationTestDatabase>>;
let collaboration: Kysely<OwnerCollaborationDatabase>;
let memory: MemoryRepository;
let learning: MemoryLearningService;

beforeEach(async () => {
  fixture = await createRealCollaborationTestDatabase();
  const chats = new ChatRepository(fixture.db);
  await chats.bootstrap();
  collaboration = fixture.db as unknown as Kysely<OwnerCollaborationDatabase>;
  await bootstrapCollaborationDatabase(collaboration as never);
  memory = new MemoryRepository(fixture.db as never);
  learning = new MemoryLearningService(chats, memory, { MATRIX_FLAGS: "all" });
  await chats.create(owner, { id: chatId, clientRequestId: "req_publish_race", title: "Budget planning" });
  await seedChatMessages(fixture.db, chatId, 2);
  await fixture.db.insertInto("chat_runs").values({
    id: runId, chat_id: chatId, turn_id: `cturn_seed_${chatId.slice(5)}_1`, client_request_id: "req_run_race", attempt: 1,
    driver_kind: "claude-code", instance_id: "inst_claude", selection: sql`'{"instanceId":"inst_claude","model":"claude-opus-5"}'::jsonb`,
    interaction_mode: "default", permission_mode: "supervised", status: "running", history_boundary_seq: 0,
    capability_snapshot: sql`'{}'::jsonb`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  } as never).execute();
  await collaboration.insertInto("collaboration_scopes").values({
    id: scopeId, owner_type: "personal", owner_id: ownerId, organization_id: "org_ws5_publish_race",
    kind: "project", resource_id: "project_ws5_publish_race", parent_scope_id: null, membership_mode: "direct",
    lifecycle: "preparing", revision: 1, auth_epoch: 1, authority_runtime_id: runtimeId, authority_generation: 1,
    created_at: at, updated_at: at, deleted_at: null,
  } as never).execute();
  await createProjectInheritanceResolver({ db: collaboration }).bindOwnedResource({ projectScopeId: scopeId, ownerId,
    kind: "chat", resourceId: chatId, authorityRuntimeId: runtimeId, authorityGeneration: 1, revision: 1, readiness: "ready" });
  await memory.remember(owner, { content: "Salary is 90k", kind: "fact", scope: "private", source, state: "active" });
});
afterEach(async () => { vi.restoreAllMocks(); await fixture?.destroy(); });

function publish(beforeCommit: () => Promise<void> = async () => {}) {
  return collaboration.transaction().execute(async (trx: Transaction<OwnerCollaborationDatabase>) => {
    await trx.selectFrom("collaboration_scopes").select("id").where("id", "=", scopeId).forUpdate().executeTakeFirstOrThrow();
    await reconcileProjectMembershipAtPublication(trx, { projectScopeId: scopeId, ownerType: "personal", ownerId,
      requestedBy: ownerId, destinationAuthorityRuntimeId: runtimeId, destinationAuthorityGeneration: 1, now: new Date(at),
      createEventId: () => "60000000-0000-4000-8000-000000000c45" });
    await trx.updateTable("collaboration_scopes").set({ lifecycle: "shared" }).where("id", "=", scopeId).execute();
    await beforeCommit();
  });
}
const pause = () => new Promise((resolve) => setTimeout(resolve, 400));
const received = async () => (await sql<{ received: boolean }>`SELECT received_private_memory AS received FROM chat_runs
  WHERE id = ${runId}`.execute(fixture.db)).rows[0]?.received;

// Fault: recall reads private memory without the chat lock, publication's fence runs in between, and the private
// text reaches a run whose transcript is shared a moment later.
it("makes publication wait for a recall in flight and then refuse, because the run now holds private memory", async () => {
  const selecting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const select = memory.listForConsumer.bind(memory);
  vi.spyOn(memory, "listForConsumer").mockImplementation(async (...args) => {
    selecting.resolve();
    await release.promise;
    return select(...args);
  });
  const recall = learning.recallForRun(owner, { runId }, { limit: 12 });
  await selecting.promise;
  let settled = false;
  const publication = publish().then(() => "published", (error: unknown) => error).finally(() => { settled = true; });
  await pause();
  const settledDuringRecall = settled;
  release.resolve();
  expect((await recall).items.map((item) => item.content)).toEqual(["Salary is 90k"]);
  expect(await publication).toMatchObject({ name: "ProjectMembershipTransitionError", code: "conflict" });
  expect(settledDuringRecall).toBe(false);
  expect(await received()).toBe(true);
});

// Fault: a recall that starts while publication is committing reads the chat as still private.
it("makes a recall wait for a publication in flight and then return no private memory", async () => {
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const publication = publish(async () => { locked.resolve(); await release.promise; });
  await locked.promise;
  let settled = false;
  const recall = learning.recallForRun(owner, { runId }, { limit: 12 }).finally(() => { settled = true; });
  await pause();
  const settledDuringPublication = settled;
  release.resolve();
  await publication;
  expect((await recall).items).toEqual([]);
  expect(settledDuringPublication).toBe(false);
  expect(await received()).toBe(false);
});
