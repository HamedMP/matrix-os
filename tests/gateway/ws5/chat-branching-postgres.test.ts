import { afterEach, beforeEach, expect, it } from "vitest";
import { sql } from "kysely";
import { catalog } from "../chat-orchestrator-test-support.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { ChatForkRepository, ChatForkRequestMismatchError, ChatForkTargetError } from "../../../packages/gateway/src/chat/fork-repository.js";
import { ChatRewindRepository, ChatRewindUnavailableError } from "../../../packages/gateway/src/chat/rewind-repository.js";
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

// Fault: a rewind lands between cut validation and copying, so the fork commits a copy that matches neither state.
it("waits for a rewind in flight on the parent and then refuses the rewound cut", async () => {
  await chats.create(owner, { id: "chat_pg_rewound", clientRequestId: "req_pg_rewound", title: "Parent" });
  const ids = await seedChatMessages(fixture.db, "chat_pg_rewound", 40);
  const forks = new ChatForkRepository(chats);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let locked = () => {};
  const ready = new Promise<void>((resolve) => { locked = resolve; });
  const rewind = fixture.db.transaction().execute(async (trx) => {
    await sql`SELECT id FROM chats WHERE id='chat_pg_rewound' FOR UPDATE`.execute(trx);
    await sql`UPDATE chat_messages SET rewound_by='rwd_pgrace01' WHERE chat_id='chat_pg_rewound' AND seq > 10`.execute(trx);
    locked();
    await held;
  });
  await ready;
  let settled = false;
  const forked = forks.fork(owner, "chat_pg_rewound", { clientRequestId: "req_pg_fork_race", throughMessageId: ids[19] })
    .then((result) => ({ result }), (error: unknown) => ({ error })).finally(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const settledWhileRewinding = settled;
  release();
  await rewind;
  const outcome = await forked;
  expect(settledWhileRewinding).toBe(false);
  expect("error" in outcome && outcome.error).toBeInstanceOf(ChatForkTargetError);
  const leftovers = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chats WHERE fork_provenance IS NOT NULL`.execute(fixture.db);
  expect(leftovers.rows[0]?.count).toBe("0");
});

it("converges concurrent forks that reuse a request id for different cuts on one fork and one conflict", async () => {
  await chats.create(owner, { id: "chat_pg_bound", clientRequestId: "req_pg_bound", title: "Parent" });
  const ids = await seedChatMessages(fixture.db, "chat_pg_bound", 40);
  const forks = new ChatForkRepository(chats);
  const outcomes = await Promise.allSettled([9, 19].map((index) =>
    forks.fork(owner, "chat_pg_bound", { clientRequestId: "req_pg_bound_fork", throughMessageId: ids[index] })));
  expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(["fulfilled", "rejected"]);
  const rejected = outcomes.find((outcome) => outcome.status === "rejected");
  expect(rejected?.status === "rejected" && rejected.reason).toBeInstanceOf(ChatForkRequestMismatchError);
  const forksStored = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chats WHERE fork_provenance IS NOT NULL`.execute(fixture.db);
  expect(forksStored.rows[0]?.count).toBe("1");
});

it("keeps one master chat per scope across concurrent ensures on separate connections", async () => {
  const masters = new MasterChatRepository(chats);
  const results = await Promise.all(Array.from({ length: 6 }, () => masters.ensure(owner, "global")));
  expect(new Set(results.map((r) => r.record.chat.id)).size).toBe(1);
});

it("checks Undo after a concurrent turn admission releases the chat lock", async () => {
  const chatId = "chat_pg_undo_race";
  await chats.create(owner, { id: chatId, clientRequestId: "req_pg_undo_race", title: "Transcript" });
  const ids = await seedChatMessages(fixture.db, chatId, 4);
  const rewinds = new ChatRewindRepository(chats);
  const { rewind } = await rewinds.rewind(owner, chatId, {
    clientRequestId: "req_pg_rewind", throughMessageId: ids[1]!, baseRevision: (await chats.get(owner, chatId))!.chat.revision,
  });
  const ready = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const admission = chats.withTransaction(async (scoped) => {
    const now = new Date().toISOString();
    const turnId = "cturn_pg_undo_race";
    const messageId = "msg_pg_undo_race";
    const clientRequestId = "req_pg_new_turn";
    const selection = { instanceId: "codex_default", model: "gpt-5.6-sol" };
    await scoped.admitTurn(owner, {
      chatId, baseRevision: rewind.revisionAfter,
      message: { id: messageId, chatId, seq: 5, role: "user", purpose: "ai_request", state: "committed",
        turnId, parts: [{ type: "text", text: "New work" }], createdAt: now },
      turn: { id: turnId, chatId, clientRequestId, baseMessageSeq: 4, inputMessageId: messageId,
        status: "accepted", createdAt: now, updatedAt: now },
      run: { id: "run_pg_undo_race", chatId, turnId, attempt: 1, driverKind: "codex", instanceId: selection.instanceId,
        selection, interactionMode: "default", permissionMode: "supervised", status: "accepted", historyBoundarySeq: 4,
        capabilitySnapshot: { revision: catalog().revision, rootChat: true, attachments: ["file"], resources: ["file"],
          tools: ["read"], approvals: true, userInput: true, resume: true, cancellation: true, steering: "same_run",
          worktrees: "optional", interactionModes: ["default"], permissionModes: ["supervised"] },
        createdAt: now, updatedAt: now },
    });
    ready.resolve();
    await release.promise;
  });
  try {
    await Promise.race([ready.promise, admission]);
    const undo = rewinds.undo(owner, chatId, rewind.id, { baseRevision: rewind.revisionAfter })
      .then(() => null, (error: unknown) => error);
    const settled = await Promise.race([undo.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 80))]);
    release.resolve();
    await admission;
    expect(settled).toBe(false);
    expect(await undo).toBeInstanceOf(ChatRewindUnavailableError);
  } finally {
    release.resolve();
    await admission;
  }
});
