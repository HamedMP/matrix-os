import { afterEach, beforeEach, expect, it } from "vitest";
import { sql } from "kysely";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createCanonicalChatService } from "../../packages/gateway/src/chat/service.js";
import { createCanonicalChatRoutes } from "../../packages/gateway/src/chat/routes.js";
import { withChatUsageDeletion } from "../../packages/gateway/src/chat-usage-deletion.js";
import { createRealCollaborationTestDatabase } from "./collaboration-test-support.js";

const owner = { type: "personal" as const, ownerId: "archive_delete_owner" };
let fixture: Awaited<ReturnType<typeof createRealCollaborationTestDatabase>>;
let repository: ChatRepository;
beforeEach(async () => {
  fixture = await createRealCollaborationTestDatabase();
  repository = new ChatRepository(fixture.db);
  await repository.bootstrap();
});
afterEach(async () => { await fixture?.destroy(); });

function route(userId = owner.ownerId) {
  return createCanonicalChatRoutes({
    service: withChatUsageDeletion(createCanonicalChatService(repository), { cancelChat() {} }),
    getPrincipal: () => ({ source: "jwt", userId }),
  });
}
async function archive() {
  const created = await repository.create(owner, { id: "chat_archive_delete", clientRequestId: "req_archive_create", title: "Design notes" });
  return repository.update(owner, created.chat.id, { baseRevision: created.chat.revision, lifecycle: "archived" });
}
function remove(revision: number, request = "req_archive_delete") {
  return route().request(`/api/chats/chat_archive_delete/archived?clientRequestId=${request}&baseRevision=${revision}`, { method: "DELETE" });
}

it("rejects a restored or re-archived target and leaves its data intact", async () => {
  const archived = await archive();
  const restored = await repository.update(owner, archived.chat.id, { baseRevision: archived.chat.revision, lifecycle: "active" });
  expect((await remove(archived.chat.revision)).status).toBe(409);
  expect((await repository.get(owner, archived.chat.id))?.chat.lifecycle).toBe("active");
  await repository.update(owner, archived.chat.id, { baseRevision: restored.chat.revision, lifecycle: "archived" });
  expect((await remove(archived.chat.revision)).status).toBe(409);
  expect((await repository.get(owner, archived.chat.id))?.chat.lifecycle).toBe("archived");
  expect((await sql<{ count: string }>`SELECT count(*) FROM chat_deletions`.execute(fixture.db)).rows[0]?.count).toBe("0");
});

it("checks lifecycle even when the supplied revision matches an active chat", async () => {
  const archived = await archive();
  const restored = await repository.update(owner, archived.chat.id, { baseRevision: archived.chat.revision, lifecycle: "active" });
  expect((await remove(restored.chat.revision)).status).toBe(409);
  expect(await repository.get(owner, archived.chat.id)).toBeTruthy();
});

it("deletes the confirmed archive once and preserves idempotent retries", async () => {
  const archived = await archive();
  expect((await remove(archived.chat.revision)).status).toBe(200);
  expect((await remove(archived.chat.revision)).status).toBe(200);
  expect(await repository.get(owner, archived.chat.id)).toBeNull();
});

it("validates the archive revision and scopes deletion to its owner", async () => {
  const archived = await archive();
  for (const value of ["", "-1", "NaN", "9007199254740992"]) {
    expect((await route().request(`/api/chats/${archived.chat.id}/archived?clientRequestId=req_invalid&baseRevision=${value}`, { method: "DELETE" })).status).toBe(400);
  }
  expect((await route("another_owner").request(`/api/chats/${archived.chat.id}/archived?clientRequestId=req_other&baseRevision=${archived.chat.revision}`, { method: "DELETE" })).status).toBe(404);
  expect(await repository.get(owner, archived.chat.id)).toBeTruthy();
});

it("rechecks the archive after waiting for a concurrent restore transaction", async () => {
  const archived = await archive();
  let pending!: Promise<Response>;
  await fixture.db.transaction().execute(async trx => {
    await sql`SELECT id FROM chats WHERE id=${archived.chat.id} FOR UPDATE`.execute(trx);
    pending = remove(archived.chat.revision);
    // A second real connection must reach the row lock before the restore commits.
    await expect.poll(async () => (await sql<{ waiting: boolean }>`SELECT EXISTS (
      SELECT 1 FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid
      WHERE a.datname=current_database() AND a.wait_event_type='Lock'
        AND l.relation='chats'::regclass AND a.pid<>pg_backend_pid()
    ) AS waiting`.execute(fixture.db)).rows[0]?.waiting).toBe(true);
    await sql`UPDATE chats SET lifecycle='active', revision=revision+1 WHERE id=${archived.chat.id}`.execute(trx);
  });
  expect((await pending).status).toBe(409);
  expect((await repository.get(owner, archived.chat.id))?.chat.lifecycle).toBe("active");
});
