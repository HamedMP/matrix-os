import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "kysely";
import { CanonicalChatDetailResponseSchema, CanonicalForkChatResponseSchema } from "@matrix-os/contracts";
import { createChatBranchingRoutes } from "../../../packages/gateway/src/chat/branching-routes.js";
import { ChatForkRepository } from "../../../packages/gateway/src/chat/fork-repository.js";
import type { ChatExecutionRootResolver } from "../../../packages/gateway/src/chat/execution-root.js";
import { CanonicalChatOrchestrator } from "../../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry } from "../../../packages/gateway/src/chat/provider-adapter.js";
import type { ProjectConfig } from "../../../packages/gateway/src/project-manager.js";
import { bootstrapProjectTaskDatabase, type ProjectTaskDb } from "../../../packages/gateway/src/project-tasks/database.js";
import { ProjectTaskRepository } from "../../../packages/gateway/src/project-tasks/repository.js";
import { createProjectChatHook } from "../../../packages/gateway/src/project-tasks/task-chats.js";
import { adapter, catalog } from "../chat-orchestrator-test-support.js";
import { createWs5TestApp, seedChatMessages } from "./ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let parentId: string;
let ids: string[];
beforeEach(async () => {
  h = await createWs5TestApp();
  const parent = await h.chats.create(h.owner(), { id: "chat_fork_parent", clientRequestId: "req_fork_parent", title: "Plan my week" });
  parentId = parent.chat.id;
  ids = await seedChatMessages(h.fixture.db, parentId, 30);
});
afterEach(async () => { await h?.destroy(); });

const fork = (body: unknown, chatId = parentId) => h.app.request(`/api/chats/${chatId}/fork`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

describe("forking a project chat", () => {
  const project: ProjectConfig = {
    id: "proj_fork", name: "Project", slug: "fork-project", kind: "folder", localPath: "/workspace/project",
    addedAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
    ownerScope: { type: "user", id: "user_ws5_owner" },
  };
  const worktreeId = "wt_0123456789abcdef";
  const projectParentId = "chat_fork_project_parent";
  const selection = { instanceId: "codex_default", model: "gpt-5.6-sol" };
  let projectAvailable: boolean;
  let projectIds: string[];

  beforeEach(async () => {
    projectAvailable = true;
    const db = h.fixture.db as unknown as ProjectTaskDb;
    await bootstrapProjectTaskDatabase(db);
    h.chats.setProjectChatHook(createProjectChatHook({
      repository: new ProjectTaskRepository(db),
      projects: {
        async getProjectById(ownerScope, id) {
          return projectAvailable && id === project.id && ownerScope.type === project.ownerScope.type && ownerScope.id === project.ownerScope.id
            ? { ok: true, project } : { ok: false, status: 404, error: { code: "not_found", message: "Project was not found" } };
        },
      },
    }));
    await h.chats.create(h.owner(), {
      id: projectParentId, clientRequestId: "req_fork_project_parent", title: "Project chat",
      projectId: project.id, defaultWorktreeId: worktreeId, currentSelection: selection,
    });
    projectIds = await seedChatMessages(h.fixture.db, projectParentId, 2);
  });

  async function forkProjectChat() {
    const response = await fork({ clientRequestId: "req_fork_project", throughMessageId: projectIds.at(-1) }, projectParentId);
    expect(response.status).toBe(201);
    return CanonicalForkChatResponseSchema.parse(await response.json()).record;
  }

  // Fault: a fork silently loses the parent's project and saved workspace.
  it("keeps the parent's project and saved worktree in the same owner scope", async () => {
    const record = await forkProjectChat();
    expect(record.projectId).toBe(project.id);
    expect(await h.chats.getExecutionDefault(h.owner(), record.chat.id)).toEqual({ projectId: project.id, worktreeId });
  });

  // Fault: a project-required provider rejects the next message unless the caller names a workspace.
  it("admits a follow-up in the inherited worktree without an explicit workspace", async () => {
    const record = await forkProjectChat();
    const baseCatalog = catalog();
    const resolve = vi.fn<ChatExecutionRootResolver["resolve"]>(async (_owner, ref) => ({
      ref, fingerprint: "a".repeat(64), primaryWorkspaceRoot: "/workspace/worktree", projectSlug: project.slug,
    }));
    const run = new CanonicalChatOrchestrator({
      repository: h.chats,
      catalog: { getCatalog: async () => ({ ...baseCatalog,
        instances: baseCatalog.instances.map((instance) => ({ ...instance, workspaceRequirement: "project_required" })),
      }) },
      adapters: new CanonicalChatProviderRegistry([adapter(async function* () {
        yield { type: "run.completed", outcome: "completed" };
      })]),
      executionRoots: { resolve, revalidate: async (_owner, provenance) => ({ ...provenance, primaryWorkspaceRoot: "/workspace/worktree" }) },
    });
    try {
      const { admission, turn } = await run.admitTurn({ source: "jwt", userId: h.owner().ownerId }, h.owner(), record.chat.id, {
        clientRequestId: "req_fork_project_follow_up", baseRevision: record.chat.revision,
        parts: [{ type: "text", text: "Continue" }], selection, interactionMode: "default", permissionMode: "supervised",
      });
      expect(admission).toBe("accepted");
      expect(turn.chatId).toBe(record.chat.id);
      expect(resolve).toHaveBeenCalledWith(h.owner(), { kind: "worktree", projectId: project.id, worktreeId });
      await run.drain();
    } finally {
      await run.close();
    }
  });

  // Fault: blindly copying the parent workspace carries a stale project association into the fork.
  it("forks without a project or worktree after the owner loses access to the project", async () => {
    projectAvailable = false;
    const record = await forkProjectChat();
    expect(record.projectId).toBeUndefined();
    expect(await h.chats.getExecutionDefault(h.owner(), record.chat.id)).toBeNull();
  });
});

// Fault: fork copies past the cut, mutates the parent, or the copy is not readable through the real detail route.
it("copies committed messages up to and including the chosen reply into a new chat", async () => {
  const parentBefore = await h.chats.get(h.owner(), parentId);
  const response = await fork({ clientRequestId: "req_fork_a", throughMessageId: ids[11] });
  expect(response.status).toBe(201);
  const body = CanonicalForkChatResponseSchema.parse(await response.json());
  expect(body.copiedMessages).toBe(12);
  expect(body.record.chat.title).toBe("Fork · Plan my week");
  expect(body.record.chat.forkProvenance).toEqual({ parentChatId: parentId, throughMessageId: ids[11] });
  expect(body.parent).toEqual({ chatId: parentId, title: "Plan my week" });
  const detail = CanonicalChatDetailResponseSchema.parse(await (await h.app.request(`/api/chats/${body.record.chat.id}`)).json());
  expect(detail.messages.map((m) => m.parts[0])).toEqual(Array.from({ length: 12 }, (_, i) =>
    ({ type: "text", text: i % 2 === 0 ? `question ${i + 1}` : `answer ${i + 1}` })));
  expect(new Set(detail.messages.map((m) => m.id)).size).toBe(12);
  expect(detail.messages.every((m) => !ids.includes(m.id))).toBe(true);
  expect(detail.runs).toEqual([]);
  const parentAfter = await h.chats.get(h.owner(), parentId);
  expect(parentAfter?.chat.revision).toBe(parentBefore?.chat.revision);
  expect(parentAfter?.chat.messageCount).toBe(parentBefore?.chat.messageCount);
});

// Fault: a retried fork creates a second chat. (Concurrent retries on two connections: chat-fork-postgres.test.ts.)
it("is idempotent by clientRequestId", async () => {
  const a = await fork({ clientRequestId: "req_fork_same", throughMessageId: ids[3] });
  const b = await fork({ clientRequestId: "req_fork_same", throughMessageId: ids[3] });
  expect([a.status, b.status]).toEqual([201, 201]);
  const [ja, jb] = [await a.json(), await b.json()];
  expect(ja.record.chat.id).toBe(jb.record.chat.id);
  const forks = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chats WHERE fork_provenance IS NOT NULL`.execute(h.fixture.db);
  expect(forks.rows[0]?.count).toBe("1");
  const messages = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_messages WHERE chat_id=${ja.record.chat.id}`.execute(h.fixture.db);
  expect(messages.rows[0]?.count).toBe("4");
});

// Fault: a replay reports the fork's current length, which grows with later turns and fails validation past 5,000.
it("replays the number of messages the fork originally copied", async () => {
  const request = { clientRequestId: "req_fork_count", throughMessageId: ids[3] };
  const first = CanonicalForkChatResponseSchema.parse(await (await fork(request)).json());
  expect(first.copiedMessages).toBe(4);
  const forkId = first.record.chat.id;
  await seedChatMessages(h.fixture.db, forkId, 2, 5);
  await sql`UPDATE chats SET message_count = 6000 WHERE id = ${forkId}`.execute(h.fixture.db);
  const replay = await fork(request);
  expect(replay.status).toBe(201);
  const body = CanonicalForkChatResponseSchema.parse(await replay.json());
  expect([body.record.chat.id, body.copiedMessages]).toEqual([forkId, 4]);
});

// Fault: deleting the fork cascades its receipt, so a delayed retry of the same request recreates the deleted copy.
it("does not recreate a deleted fork when its request is retried", async () => {
  const request = { clientRequestId: "req_fork_deleted", throughMessageId: ids[3] };
  const first = CanonicalForkChatResponseSchema.parse(await (await fork(request)).json());
  const archived = await h.chats.update(h.owner(), first.record.chat.id, { baseRevision: first.record.chat.revision, lifecycle: "archived" });
  await h.chats.hardDelete(h.owner(), { chatId: archived.chat.id, archivedRevision: archived.chat.revision, clientRequestId: "req_delete_fork" });
  const forksLeft = async () => (await sql<{ count: string }>`SELECT count(*)::text AS count FROM chats
    WHERE fork_provenance IS NOT NULL`.execute(h.fixture.db)).rows[0]?.count;
  expect(await forksLeft()).toBe("0");
  for (let attempt = 0; attempt < 2; attempt++) {
    const retried = await fork(request);
    expect(retried.status).toBe(404);
    expect(await forksLeft()).toBe("0");
  }
  // A different request id may still fork the same cut.
  expect((await fork({ ...request, clientRequestId: "req_fork_deleted_new" })).status).toBe(201);
});

// Fault: a retry whose first response was lost answers 404 once the parent is deleted, although the fork it created survives.
it("replays a committed fork after its parent is deleted, and still requires the parent to create one", async () => {
  const request = { clientRequestId: "req_fork_orphan", throughMessageId: ids[3] };
  const first = CanonicalForkChatResponseSchema.parse(await (await fork(request)).json());
  const parent = (await h.chats.get(h.owner(), parentId))!;
  const archived = await h.chats.update(h.owner(), parentId, { baseRevision: parent.chat.revision, lifecycle: "archived" });
  await h.chats.hardDelete(h.owner(), { chatId: parentId, archivedRevision: archived.chat.revision, clientRequestId: "req_delete_parent" });

  const retried = await fork(request);
  expect(retried.status).toBe(201);
  const body = CanonicalForkChatResponseSchema.parse(await retried.json());
  expect([body.record.chat.id, body.copiedMessages, body.parent.chatId]).toEqual([first.record.chat.id, 4, parentId]);
  expect((await fork({ ...request, clientRequestId: "req_fork_orphan_new" })).status).toBe(404);
  // Another caller's request id never replays this caller's receipt.
  h.actAs("user_ws5_other");
  expect((await fork(request)).status).toBe(404);
});

// Fault: a database bootstrapped with the earlier cascading receipt reference keeps deleting receipts with their fork.
it("moves an existing cascading receipt reference to a tombstone on bootstrap", async () => {
  await sql`ALTER TABLE chat_fork_receipts DROP CONSTRAINT chat_fork_receipts_fork_chat_id_fkey`.execute(h.fixture.db);
  await sql`ALTER TABLE chat_fork_receipts ALTER COLUMN fork_chat_id SET NOT NULL`.execute(h.fixture.db);
  await sql`ALTER TABLE chat_fork_receipts ADD CONSTRAINT chat_fork_receipts_fork_chat_id_fkey
    FOREIGN KEY (fork_chat_id) REFERENCES chats(id) ON DELETE CASCADE`.execute(h.fixture.db);
  await h.chats.bootstrap();
  await h.chats.bootstrap();
  const references = await sql<{ confdeltype: string }>`SELECT confdeltype FROM pg_constraint
    WHERE conrelid = 'chat_fork_receipts'::regclass AND contype = 'f'`.execute(h.fixture.db);
  expect(references.rows).toEqual([{ confdeltype: "n" }]);
});

// Fault: a request id already used to create a chat returns that unrelated chat as the fork, or copies into it.
it("rejects a clientRequestId that already created an unrelated chat", async () => {
  const response = await fork({ clientRequestId: "req_fork_parent", throughMessageId: ids[3] });
  expect(response.status).toBe(409);
  const parent = await h.chats.get(h.owner(), parentId);
  expect(parent?.chat.forkProvenance).toBeUndefined();
  const messages = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_messages WHERE chat_id=${parentId}`.execute(h.fixture.db);
  expect(messages.rows[0]?.count).toBe("30");
  const chats = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chats`.execute(h.fixture.db);
  expect(chats.rows[0]?.count).toBe("1");
});

// Fault: a replayed request id silently accepts changes to the parent, cut, model choice or title.
it("returns the same fork only for the same parent, cut, selection and normalized title", async () => {
  const selection = { instanceId: "inst_claude", model: "claude-opus-5" };
  const request = { clientRequestId: "req_fork_bound", throughMessageId: ids[3], title: "Keep this title" };
  const first = await fork(request);
  expect(first.status).toBe(201);
  const { id: forkId, title } = (await first.json()).record.chat;
  expect(title).toBe(request.title);
  expect((await fork({ ...request, throughMessageId: ids[5] })).status).toBe(409);
  // A whole-chat fork is a different cut, so it cannot reuse this request id.
  expect((await fork({ ...request, throughMessageId: undefined })).status).toBe(409);
  expect((await fork({ ...request, selection })).status).toBe(409);
  const changedTitle = await fork({ ...request, title: "A different title" });
  expect(changedTitle.status).toBe(409);
  expect((await changedTitle.json()).error).toMatchObject({ code: "chat_conflict" });
  expect((await fork({ ...request, title: undefined })).status).toBe(409);
  const other = await h.chats.create(h.owner(), { id: "chat_fork_other_parent", clientRequestId: "req_fork_other_parent", title: "Other" });
  const otherIds = await seedChatMessages(h.fixture.db, other.chat.id, 4);
  expect((await fork({ ...request, throughMessageId: otherIds[1] }, other.chat.id)).status).toBe(409);
  const again = await fork({ ...request, title: `  ${request.title}  ` });
  expect(again.status).toBe(201);
  expect((await again.json()).record.chat.id).toBe(forkId);
  const copied = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_messages WHERE chat_id=${forkId}`.execute(h.fixture.db);
  expect(copied.rows[0]?.count).toBe("4");
  const forks = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chats WHERE fork_provenance IS NOT NULL`.execute(h.fixture.db);
  expect(forks.rows[0]?.count).toBe("1");
});

// Fault: an outsider can read another owner's chat by forking it; a member cannot fork into their own chat.
it("lets members fork into their own chat and hides the parent from everyone else", async () => {
  h.actAs("user_outsider");
  expect((await fork({ clientRequestId: "req_fork_out", throughMessageId: ids[1] })).status).toBe(404);
  await h.fixture.db.insertInto("chat_members").values({ chat_id: parentId, principal_type: "user", principal_id: "user_viewer", role: "viewer" }).execute();
  h.actAs("user_viewer");
  const response = await fork({ clientRequestId: "req_fork_viewer", throughMessageId: ids[1] });
  expect(response.status).toBe(201);
  const forked = await h.fixture.db.selectFrom("chats").select(["owner_id"]).where("id", "=", (await response.json()).record.chat.id).executeTakeFirstOrThrow();
  expect(forked.owner_id).toBe("user_viewer");
});

// Fault: an uncommitted or foreign message is accepted as the cut.
it("refuses a cut that is not a committed message of this chat", async () => {
  const other = await h.chats.create(h.owner(), { id: "chat_fork_other", clientRequestId: "req_fork_other", title: "Other" });
  const otherIds = await seedChatMessages(h.fixture.db, other.chat.id, 2);
  expect((await fork({ clientRequestId: "req_fork_foreign", throughMessageId: otherIds[0] })).status).toBe(409);
  await sql`UPDATE chat_messages SET state='pending' WHERE id=${ids[5]}`.execute(h.fixture.db);
  expect((await fork({ clientRequestId: "req_fork_pending", throughMessageId: ids[5] })).status).toBe(409);
  const leftovers = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chats WHERE title LIKE 'Fork ·%'`.execute(h.fixture.db);
  expect(leftovers.rows[0]?.count).toBe("0");
});

// Fault: an unbounded fork copies a huge transcript in one request.
it("answers 413 when the copy would exceed 5,000 messages", async () => {
  const big = await h.chats.create(h.owner(), { id: "chat_fork_big", clientRequestId: "req_fork_big", title: "Big" });
  const bigIds = await seedChatMessages(h.fixture.db, big.chat.id, 5_001);
  const response = await fork({ clientRequestId: "req_fork_big_try", throughMessageId: bigIds[5_000] }, big.chat.id);
  expect(response.status).toBe(413);
  expect((await response.json()).error.safeMessage).toContain("Fork from an earlier reply");
});

it("validates input, limits the body, and is off with the host kill switch", async () => {
  const bad = await fork({ clientRequestId: "req_fork_bad", throughMessageId: "not-a-message" });
  expect(bad.status).toBe(400);
  expect(JSON.stringify(await bad.json())).not.toContain("issues");
  expect((await fork({ clientRequestId: "req_fork_pad", throughMessageId: ids[1], title: "x".repeat(9_000) })).status).toBe(413);
  const off = createChatBranchingRoutes({ fork: new ChatForkRepository(h.chats), getPrincipal: () => ({ source: "jwt", userId: "user_ws5_owner" }),
    env: { MATRIX_FLAGS: "all", MATRIX_CHAT_BRANCHING: "off" } });
  const response = await off.request(`/api/chats/${parentId}/fork`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ clientRequestId: "req_fork_off", throughMessageId: ids[1] }) });
  expect(response.status).toBe(503);
  for (const env of [{}, { MATRIX_FLAGS: "studio_v2_chat" }, { MATRIX_FLAGS: "all,-studio_v2" }]) {
    const gated = createChatBranchingRoutes({ fork: new ChatForkRepository(h.chats), getPrincipal: () => ({ source: "jwt", userId: "user_ws5_owner" }), env });
    expect((await gated.request(`/api/chats/${parentId}/fork`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientRequestId: "req_fork_gated", throughMessageId: ids[1] }) })).status).toBe(503);
  }
  const missing = createChatBranchingRoutes({ fork: null, getPrincipal: () => ({ source: "jwt", userId: "user_ws5_owner" }), env: { MATRIX_FLAGS: "all" } });
  expect((await missing.request(`/api/chats/${parentId}/fork`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ clientRequestId: "req_fork_missing", throughMessageId: ids[1] }) })).status).toBe(503);
});

// Fault: a fork copies Google-sourced content outside the revocation and retention records that clean it up.
it("refuses to fork a chat that holds Google context, and creates nothing", async () => {
  await sql`CREATE TABLE IF NOT EXISTS google_context_markers (id UUID PRIMARY KEY, owner_id TEXT NOT NULL, chat_id TEXT NOT NULL)`.execute(h.fixture.db);
  await sql`INSERT INTO google_context_markers (id, owner_id, chat_id) VALUES (gen_random_uuid(), ${h.owner().ownerId}, ${parentId})`.execute(h.fixture.db);
  const response = await fork({ clientRequestId: "req_fork_google", throughMessageId: ids[3] });
  expect(response.status).toBe(409);
  expect((await response.json()).error.safeMessage).toContain("Google");
  const leftovers = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chats WHERE title LIKE 'Fork ·%'`.execute(h.fixture.db);
  expect(leftovers.rows[0]?.count).toBe("0");
});

// Fault: the row menu's Fork (no chosen reply) copies nothing, or copies rewound messages.
it("forks through the latest visible reply when no message is chosen", async () => {
  await sql`UPDATE chat_messages SET rewound_by = 'rwd_seedseed1' WHERE chat_id = ${parentId} AND seq > 20`.execute(h.fixture.db);
  const response = await fork({ clientRequestId: "req_fork_row" });
  expect(response.status).toBe(201);
  const body = CanonicalForkChatResponseSchema.parse(await response.json());
  expect(body.copiedMessages).toBe(20);
  expect(body.record.chat.forkProvenance).toEqual({ parentChatId: parentId, throughMessageId: ids[19] });
});
