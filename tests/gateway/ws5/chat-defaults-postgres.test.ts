import { afterEach, beforeEach, expect, it } from "vitest";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { ChatDefaultsConflictError, ChatDefaultsRepository, recordProjectRecall } from "../../../packages/gateway/src/chat/chat-defaults-repository.js";
import { createRealCollaborationTestDatabase } from "../collaboration-test-support.js";

// Real PostgreSQL, pooled connections: the races PGlite's single session cannot show.
const owner = { type: "personal" as const, ownerId: "user_ws5_owner" };
const sol = { instanceId: "codex_default", model: "gpt-5.6-sol" };
const opus = { instanceId: "claude_default", model: "claude-opus-5" };
let fixture: Awaited<ReturnType<typeof createRealCollaborationTestDatabase>>;
let defaults: ChatDefaultsRepository;
beforeEach(async () => {
  fixture = await createRealCollaborationTestDatabase();
  await new ChatRepository(fixture.db).bootstrap();
  defaults = new ChatDefaultsRepository(fixture.db as never);
});
afterEach(async () => { await fixture?.destroy(); });

/** Exactly one fulfilled write; every other one is a conflict naming the winner's revision. */
function expectOneWinner(results: PromiseSettledResult<unknown>[], winnerRevision: number) {
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  for (const result of results.filter((entry) => entry.status === "rejected")) {
    expect(result.reason).toBeInstanceOf(ChatDefaultsConflictError);
    expect((result.reason as ChatDefaultsConflictError).currentRevision).toBe(winnerRevision);
  }
}

// Fault: two Settings windows writing from the same revision both succeed, so one silently loses (first write included).
it("lets exactly one of several same-revision New chats writes win, including the owner's first write", async () => {
  const results = await Promise.allSettled([sol, opus, sol, opus].map((selection) => defaults.setNewChat(owner, { baseRevision: 0, selection })));
  expectOneWinner(results, 1);
  expect((await defaults.get(owner)).revision).toBe(1);
});

// Fault: same-revision project writes both commit and the record's revision undercounts them.
it("lets exactly one of several same-revision project writes win", async () => {
  await defaults.setNewChat(owner, { baseRevision: 0, selection: null });
  const results = await Promise.allSettled(["proj_a", "proj_b", "proj_a"].map((projectId) =>
    defaults.setProject(owner, projectId, { baseRevision: 1, selection: opus })));
  expectOneWinner(results, 2);
  const record = await defaults.get(owner);
  expect(record.revision).toBe(2);
  expect(Object.keys(record.projects)).toHaveLength(1);
});

// Fault: concurrent first turns for one owner deadlock or fail admission on the owner's record, or lose a recall.
it("records concurrent first-turn recalls from separate admissions without failing either", async () => {
  const recall = (chatId: string, projectId: string) => fixture.db.transaction().execute((trx) => recordProjectRecall(trx, owner,
    { chatId, turnId: `cturn_${chatId}`, projectId, selection: sol, interactionMode: "default", permissionMode: "supervised" },
    { MATRIX_FLAGS: "all" }));
  await Promise.all([recall("chat_pg_a", "proj_a"), recall("chat_pg_b", "proj_b"), recall("chat_pg_c", "proj_a")]);
  const record = await defaults.get(owner);
  expect(record.revision).toBe(3);
  expect(Object.keys(record.projects).sort()).toEqual(["proj_a", "proj_b"]);
});
