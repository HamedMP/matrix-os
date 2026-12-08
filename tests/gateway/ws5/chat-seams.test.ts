import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sql } from "kysely";
import { createChatSeams, EPHEMERAL_MAX_RUNS, EPHEMERAL_TTL_MS, SEAM_MAX_LISTENERS } from "../../../packages/gateway/src/chat/chat-seams.js";
import { createWs5TestApp, seedChatMessages } from "./ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
const chatId = "chat_seams";
beforeEach(async () => {
  h = await createWs5TestApp();
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_seams", title: "Seams" });
  await seedChatMessages(h.fixture.db, chatId, 2);
  await sql`UPDATE chat_messages SET run_id = 'run_seams_1', parts = '[{"type":"text","text":"x"},{"type":"tool_request","toolCallId":"t1","name":"read","label":"Read file"},{"type":"tool_request","toolCallId":"t2","name":"edit","label":"Edit file"}]'::jsonb
    WHERE chat_id = ${chatId} AND seq = 2`.execute(h.fixture.db);
});
afterEach(async () => { await h?.destroy(); });

const seams = (now?: () => number) => createChatSeams({ db: h.fixture.db as never, addOutboxObserver: (o) => h.chats.addOutboxObserver(o), ...(now ? { now } : {}) });

// Fault: WS-16 counts a run twice, or sees zero tool calls for a run that used tools.
it("reports a settled run once, with its real tool-call count, and isolates a failing listener", async () => {
  const s = seams();
  const seen = vi.fn();
  s.onRunSettled(() => { throw new Error("listener bug"); });
  s.onRunSettled(seen);
  await h.chats.appendOutboxEvent(h.owner(), chatId, 1, "run.completed", { runId: "run_seams_1" });
  await h.chats.appendOutboxEvent(h.owner(), chatId, 2, "run.completed", { runId: "run_seams_1" });
  await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(1));
  expect(seen.mock.calls[0]![0]).toMatchObject({ chatId, runId: "run_seams_1", outcome: "completed", toolCalls: 2 });
  await h.chats.appendOutboxEvent(h.owner(), chatId, 3, "run.failed", { runId: "run_seams_2" });
  await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(2));
  expect(seen.mock.calls[1]![0]).toMatchObject({ outcome: "failed", toolCalls: 0 });
  s.close();
});

it("announces turn boundaries and stops after close", async () => {
  const s = seams();
  const boundary = vi.fn();
  s.onTurnBoundary(boundary);
  await h.chats.appendOutboxEvent(h.owner(), chatId, 1, "turn.accepted", {});
  await vi.waitFor(() => expect(boundary).toHaveBeenCalledWith(expect.objectContaining({ chatId })));
  s.close();
  await h.chats.appendOutboxEvent(h.owner(), chatId, 2, "turn.accepted", {});
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(boundary).toHaveBeenCalledTimes(1);
  const capped = seams();
  for (let i = 0; i < SEAM_MAX_LISTENERS; i++) capped.onRunSettled(vi.fn());
  expect(() => capped.onRunSettled(vi.fn())).toThrow();
});

// Fault (WS-13 storage rule): run-scoped context outlives its run or is written anywhere.
it("holds ephemeral context in memory only, drops it when the run settles, and bounds it", async () => {
  let clock = 0;
  const s = seams(() => clock);
  s.ephemeralContext.put("run_seams_1", { slackThread: "T1" });
  expect(s.ephemeralContext.get("run_seams_1")).toEqual({ slackThread: "T1" });
  await h.chats.appendOutboxEvent(h.owner(), chatId, 1, "run.completed", { runId: "run_seams_1" });
  await vi.waitFor(() => expect(s.ephemeralContext.get("run_seams_1")).toBeUndefined());
  s.ephemeralContext.put("run_old", { a: "1" });
  clock = EPHEMERAL_TTL_MS + 1;
  expect(s.ephemeralContext.get("run_old")).toBeUndefined();
  for (let i = 0; i <= EPHEMERAL_MAX_RUNS; i++) s.ephemeralContext.put(`run_${i}`, { i: String(i) });
  expect(s.ephemeralContext.get("run_0")).toBeUndefined();
  expect(s.ephemeralContext.get(`run_${EPHEMERAL_MAX_RUNS}`)).toEqual({ i: String(EPHEMERAL_MAX_RUNS) });
  expect(() => s.ephemeralContext.put("run_big", { blob: "x".repeat(20_000) })).toThrow();
  const tables = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_messages WHERE search_text LIKE '%slackThread%'`.execute(h.fixture.db);
  expect(tables.rows[0]?.count).toBe("0");
  s.close();
});
