import { afterEach, beforeEach, expect, it } from "vitest";
import { sql } from "kysely";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { ChatForkRepository } from "../../../packages/gateway/src/chat/fork-repository.js";
import { MasterChatRepository } from "../../../packages/gateway/src/chat/master-chat-repository.js";
import { createRealCollaborationTestDatabase } from "../collaboration-test-support.js";
import { seedChatMessages } from "./ws5-test-app.js";

// Real PostgreSQL, two pooled connections: the races PGlite's single session cannot show.
const owner = { type: "personal" as const, ownerId: "user_ws5_owner" };
let fixture: Awaited<ReturnType<typeof createRealCollaborationTestDatabase>>;
let chats: ChatRepository;
beforeEach(async () => {
  fixture = await createRealCollaborationTestDatabase();
  chats = new ChatRepository(fixture.db);
  await chats.bootstrap();
});
afterEach(async () => { await fixture?.destroy(); });

it("converges concurrent fork retries with one clientRequestId on one fully copied chat", async () => {
  await chats.create(owner, { id: "chat_pg_parent", clientRequestId: "req_pg_parent", title: "Parent" });
  const ids = await seedChatMessages(fixture.db, "chat_pg_parent", 40);
  const forks = new ChatForkRepository(chats);
  const results = await Promise.all(Array.from({ length: 4 }, () =>
    forks.fork(owner, "chat_pg_parent", { clientRequestId: "req_pg_fork", throughMessageId: ids[19] })));
  expect(new Set(results.map((r) => r.record.chat.id)).size).toBe(1);
  const copied = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_messages WHERE chat_id=${results[0]!.record.chat.id}`.execute(fixture.db);
  expect(copied.rows[0]?.count).toBe("20");
});

it("keeps one master chat per scope across concurrent ensures on separate connections", async () => {
  const masters = new MasterChatRepository(chats);
  const results = await Promise.all(Array.from({ length: 6 }, () => masters.ensure(owner, "global")));
  expect(new Set(results.map((r) => r.record.chat.id)).size).toBe(1);
});
