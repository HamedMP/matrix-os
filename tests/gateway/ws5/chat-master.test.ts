import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { sql } from "kysely";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { MasterChatRepository } from "../../../packages/gateway/src/chat/master-chat-repository.js";
import { createMasterChatRoutes } from "../../../packages/gateway/src/chat/master-chat-routes.js";
import { MasterChatListResponseSchema, MasterChatResponseSchema } from "@matrix-os/contracts";
import { createCollaborationTestDatabase } from "../collaboration-test-support.js";

const owner = { type: "personal" as const, ownerId: "user_master_owner" };
let fixture: Awaited<ReturnType<typeof createCollaborationTestDatabase>>;
let chats: ChatRepository;
let masters: MasterChatRepository;

beforeEach(async () => {
  fixture = await createCollaborationTestDatabase();
  chats = new ChatRepository(fixture.db);
  await chats.bootstrap();
  masters = new MasterChatRepository(chats);
});
afterEach(async () => { await fixture?.destroy(); });

function app(repository: MasterChatRepository | null = masters, userId = owner.ownerId) {
  return createMasterChatRoutes({ repository, getPrincipal: () => ({ source: "jwt", userId }), env: { MATRIX_FLAGS: "all" } });
}
const post = (body: unknown, target = app()) => target.request("/api/chats/master", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

// Fault: a second ensure (retry, second tab, WS-14 resolveDefault) creates a duplicate master chat.
it("keeps exactly one master chat per owner and scope across repeated and interleaved ensures", async () => {
  const [a, b] = await Promise.all([masters.ensure(owner, "global"), masters.ensure(owner, "global")]);
  const c = await masters.resolveDefault(owner);
  expect(a.record.chat.id).toBe(b.record.chat.id);
  expect(c.record.chat.id).toBe(a.record.chat.id);
  const project = await masters.ensure(owner, "project:matrix-os");
  expect(project.record.projectId).toBe("matrix-os");
  expect(project.record.chat.id).not.toBe(a.record.chat.id);
  const rows = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chats WHERE master_scope IS NOT NULL`.execute(fixture.db);
  expect(rows.rows[0]?.count).toBe("2");
  expect((await masters.list(owner)).map((m) => m.scope)).toEqual(["global", "project:matrix-os"]);
});

// Fault: an old deletion receipt matches a recreated master and acknowledges Delete Forever without removing it.
it("keeps the original deletion receipt and can delete a recreated project master", async () => {
  const first = await masters.ensure(owner, "project:matrix-os");
  const archived = await chats.update(owner, first.record.chat.id, { baseRevision: first.record.chat.revision, lifecycle: "archived" });
  const firstDelete = { chatId: archived.chat.id, archivedRevision: archived.chat.revision, clientRequestId: "req_delete_master_first" };
  const receipt = await chats.hardDelete(owner, firstDelete);
  expect(await chats.get(owner, first.record.chat.id)).toBeNull();

  const replacement = await masters.ensure(owner, "project:matrix-os");
  expect(replacement.record.chat.id).not.toBe(first.record.chat.id);
  expect(replacement.record.projectId).toBe("matrix-os");
  expect(await chats.hardDelete(owner, firstDelete)).toEqual(receipt);
  expect(await chats.get(owner, replacement.record.chat.id)).not.toBeNull();

  const archivedReplacement = await chats.update(owner, replacement.record.chat.id, {
    baseRevision: replacement.record.chat.revision, lifecycle: "archived",
  });
  const secondDelete = { chatId: archivedReplacement.chat.id, archivedRevision: archivedReplacement.chat.revision, clientRequestId: "req_delete_master_second" };
  expect((await chats.hardDelete(owner, secondDelete)).chatId).toBe(replacement.record.chat.id);
  expect(await chats.get(owner, replacement.record.chat.id)).toBeNull();
});

// Fault: the unique partial index is missing, so a second writer can attach the same scope to another chat.
it("rejects a second chat with the same master scope at the database", async () => {
  const first = await masters.ensure(owner, "computer:build-server");
  const other = await chats.create(owner, { id: "chat_not_master", clientRequestId: "req_not_master", title: "Other" });
  await expect(sql`UPDATE chats SET master_scope='computer:build-server' WHERE id=${other.chat.id}`.execute(fixture.db)).rejects.toThrow();
  expect((await masters.ensure(owner, "computer:build-server")).record.chat.id).toBe(first.record.chat.id);
});

// Fault: an ordinary create that used the request key Ensure derives is adopted as the master, in the wrong project.
it("never adopts an ordinary chat created with a master-looking request key", async () => {
  const derivedKey = createHash("sha256").update(`${owner.type}\0${owner.ownerId}\0project:matrix-os`).digest("hex").slice(0, 40);
  const ordinary = await chats.create(owner, {
    id: "chat_ordinary_master_key", clientRequestId: `req_master_${derivedKey}`, title: "Unrelated", projectId: "other-project",
  });
  const master = await masters.ensure(owner, "project:matrix-os");
  expect(master.record.chat.id).not.toBe(ordinary.chat.id);
  expect(master.record.projectId).toBe("matrix-os");
  expect((await masters.ensure(owner, "project:matrix-os")).record.chat.id).toBe(master.record.chat.id);
  const scopes = await sql<{ id: string; master_scope: string | null }>`SELECT id, master_scope FROM chats ORDER BY id`.execute(fixture.db);
  expect(scopes.rows).toEqual([
    { id: master.record.chat.id, master_scope: "project:matrix-os" }, { id: ordinary.chat.id, master_scope: null },
  ].sort((a, b) => a.id.localeCompare(b.id)));
});

// Fault: one owner's ensure returns or reuses another owner's master chat.
it("scopes master chats to their owner", async () => {
  const mine = await masters.ensure(owner, "global");
  const theirs = await masters.ensure({ type: "personal", ownerId: "user_other_owner" }, "global");
  expect(theirs.record.chat.id).not.toBe(mine.record.chat.id);
  const listed = MasterChatListResponseSchema.parse(await (await app(masters, "user_other_owner").request("/api/chats/master")).json());
  expect(listed.masters.map((m) => m.record.chat.id)).toEqual([theirs.record.chat.id]);
});

it("validates the scope, limits the body, and answers 503 rather than 404 when unavailable", async () => {
  const ok = await post({ scope: "global" });
  expect(ok.status).toBe(200);
  expect(MasterChatResponseSchema.parse(await ok.json()).record.chat.title).toBe("Master chat");
  for (const scope of ["", "everything", "project:../etc", "computer:", 7]) {
    const bad = await post({ scope });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(await bad.json())).not.toContain("issues");
  }
  expect((await post({ scope: "global", extra: true })).status).toBe(400);
  expect((await post({ scope: "global", pad: "x".repeat(5_000) })).status).toBe(413);
  const off = createMasterChatRoutes({ repository: masters, getPrincipal: () => ({ source: "jwt", userId: owner.ownerId }), env: { MATRIX_FLAGS: "all,-studio_v2_chat" } });
  expect((await post({ scope: "global" }, off)).status).toBe(503);
  const unavailable = await post({ scope: "global" }, app(null));
  expect(unavailable.status).toBe(503);
  expect((await unavailable.json()).error.code).toBe("service_unavailable");
});
