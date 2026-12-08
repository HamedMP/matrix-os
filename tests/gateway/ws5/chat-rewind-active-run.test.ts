import { afterEach, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { sql } from "kysely";
import { CanonicalRewindChatResponseSchema } from "@matrix-os/contracts";
import { createChatBranchingRoutes } from "../../../packages/gateway/src/chat/branching-routes.js";
import { CanonicalChatOrchestrator } from "../../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry } from "../../../packages/gateway/src/chat/provider-adapter.js";
import { ChatRewindRepository } from "../../../packages/gateway/src/chat/rewind-repository.js";
import { adapter, catalog } from "../chat-orchestrator-test-support.js";
import { createWs5TestApp, seedChatMessages, WS5_TEST_ENV } from "./ws5-test-app.js";

const chatId = "chat_rewind_run";
const principal = { userId: "user_ws5_owner", source: "jwt" as const };
const selection = { instanceId: "codex_default", model: "gpt-5.6-sol" };
let h: Awaited<ReturnType<typeof createWs5TestApp>> | undefined;
let orchestrator: CanonicalChatOrchestrator | undefined;
afterEach(async () => {
  await orchestrator?.close();
  orchestrator = undefined;
  await h?.destroy();
  h = undefined;
});

const post = (app: Hono, body: unknown) => app.request(`/api/chats/${chatId}/rewind`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// Fault (Codex P1-6): rewinding during a run can only fail, or a confirmed rewind hides messages under a live run,
// or a replayed rewind stops a newer run.
it("refuses a running chat, then on the explicit opt-in cancels the run and rewinds; a replay cancels nothing", async () => {
  let starts = 0;
  // The first reply completes; every later one stays running until its run is cancelled.
  const provider = adapter(async function* (input) {
    starts += 1;
    yield { type: "assistant.delta", delta: `reply ${starts}` };
    if (starts === 1) { yield { type: "run.completed", outcome: "completed" }; return; }
    await new Promise<void>((resolve) => {
      if (input.signal.aborted) resolve();
      input.signal.addEventListener("abort", () => resolve(), { once: true });
    });
  });
  const app = await createWs5TestApp("user_ws5_owner", {
    orchestrator: (chats) => {
      orchestrator = new CanonicalChatOrchestrator({ repository: chats, catalog: { getCatalog: async () => catalog() }, adapters: new CanonicalChatProviderRegistry([provider]) });
      return orchestrator;
    },
  });
  h = app;
  const owner = app.owner();
  await app.chats.create(owner, { id: chatId, clientRequestId: "req_rewind_run", title: "Refactor" });
  const record = async () => (await app.chats.get(owner, chatId))!;
  const send = async (clientRequestId: string, text: string) => orchestrator!.admitTurn(principal, owner, chatId, {
    clientRequestId, baseRevision: (await record()).chat.revision, parts: [{ type: "text", text }], selection, interactionMode: "default", permissionMode: "supervised",
  });
  const messages = async () => (await sql<{ id: string; rewound_by: string | null }>`SELECT id, rewound_by FROM chat_messages WHERE chat_id=${chatId} ORDER BY seq`.execute(app.fixture.db)).rows;
  const runStatus = async (runId: string) => (await sql<{ status: string }>`SELECT status FROM chat_runs WHERE id=${runId}`.execute(app.fixture.db)).rows[0]?.status;

  await send("req_turn_one", "first question");
  await vi.waitFor(async () => { expect((await record()).activeRun ?? null).toBeNull(); expect(await messages()).toHaveLength(2); });
  const second = await send("req_turn_two", "second question");
  await vi.waitFor(async () => { expect(await runStatus(second.run.id)).toBe("running"); expect(await messages()).toHaveLength(4); });
  const target = (await messages())[1]!.id;
  const staleRevision = (await record()).chat.revision;

  const busy = await post(app.app, { clientRequestId: "req_rw_plain", baseRevision: staleRevision, throughMessageId: target });
  expect(busy.status).toBe(409);
  expect((await busy.json()).error.code).toBe("chat_busy");
  expect(await runStatus(second.run.id)).toBe("running");
  expect((await messages()).every((message) => message.rewound_by === null)).toBe(true);

  const confirmed = await post(app.app, { clientRequestId: "req_rw_confirmed", baseRevision: staleRevision, throughMessageId: target, cancelActiveRun: true });
  expect(confirmed.status).toBe(200);
  const applied = CanonicalRewindChatResponseSchema.parse(await confirmed.json());
  expect(applied.rewind).toMatchObject({ throughMessageId: target, hiddenMessages: 2, status: "applied" });
  expect(await runStatus(second.run.id)).toBe("aborted");
  expect((await messages()).map((message) => message.rewound_by)).toEqual([null, null, applied.rewind.id, applied.rewind.id]);

  const third = await send("req_turn_three", "third question");
  await vi.waitFor(async () => expect(await runStatus(third.run.id)).toBe("running"));
  const replay = await post(app.app, { clientRequestId: "req_rw_confirmed", baseRevision: staleRevision, throughMessageId: target, cancelActiveRun: true });
  expect(replay.status).toBe(200);
  expect((await replay.json()).rewind.id).toBe(applied.rewind.id);
  expect(await runStatus(third.run.id)).toBe("running");
  await orchestrator!.cancelRun(owner, chatId, third.run.id);
});

async function seededRunningChat() {
  const app = await createWs5TestApp();
  h = app;
  await app.chats.create(app.owner(), { id: chatId, clientRequestId: "req_rewind_run", title: "Refactor" });
  const ids = await seedChatMessages(app.fixture.db, chatId, 6);
  await app.fixture.db.insertInto("chat_runs").values({
    id: "run_stuck_x", chat_id: chatId, turn_id: "cturn_seed_rewind_run_1", client_request_id: "req_run_stuck", attempt: 1,
    driver_kind: "claude-code", instance_id: "inst_claude", selection: sql`'{"instanceId":"inst_claude","model":"claude-opus-5"}'::jsonb`,
    interaction_mode: "default", permission_mode: "supervised", status: "running", history_boundary_seq: 0,
    capability_snapshot: sql`'{}'::jsonb`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  } as never).execute();
  return { app, ids, revision: (await sql<{ revision: string }>`SELECT revision::text AS revision FROM chats WHERE id=${chatId}`.execute(app.fixture.db)).rows[0]!.revision };
}

// Fault: a cancel that hangs holds the request open, or the rewind hides messages while the run is still going.
it("answers 409 and hides nothing when the run does not stop in time", async () => {
  const { app, ids, revision } = await seededRunningChat();
  const cancelRun = vi.fn(() => new Promise<never>(() => {}));
  const routes = new Hono().route("/", createChatBranchingRoutes({
    fork: null, rewind: new ChatRewindRepository(app.chats), cancelRun, cancelTimeoutMs: 40,
    getPrincipal: () => principal, env: WS5_TEST_ENV,
  }));
  const response = await post(routes, { clientRequestId: "req_rw_stuck", baseRevision: Number(revision), throughMessageId: ids[1], cancelActiveRun: true });
  expect(response.status).toBe(409);
  expect((await response.json()).error.code).toBe("chat_busy");
  expect(cancelRun).toHaveBeenCalledExactlyOnceWith(app.owner(), chatId, "run_stuck_x");
  const state = await sql<{ hidden: string; revision: string }>`SELECT (SELECT count(*) FROM chat_messages WHERE chat_id=${chatId} AND rewound_by IS NOT NULL)::text AS hidden,
    (SELECT revision::text FROM chats WHERE id=${chatId}) AS revision`.execute(app.fixture.db);
  expect(state.rows[0]).toEqual({ hidden: "0", revision });
});

// Fault: a gateway without orchestration reports a missing chat, or another owner stops this owner's run.
it("answers 503 without a run canceller and never cancels for another owner", async () => {
  const { app, ids, revision } = await seededRunningChat();
  const body = { clientRequestId: "req_rw_nocancel", baseRevision: Number(revision), throughMessageId: ids[1], cancelActiveRun: true };
  expect((await post(app.app, body)).status).toBe(503);
  const cancelRun = vi.fn(async () => undefined);
  const routes = new Hono().route("/", createChatBranchingRoutes({
    fork: null, rewind: new ChatRewindRepository(app.chats), cancelRun,
    getPrincipal: () => ({ userId: "user_intruder", source: "jwt" as const }), env: WS5_TEST_ENV,
  }));
  expect((await post(routes, body)).status).toBe(404);
  expect(cancelRun).not.toHaveBeenCalled();
  expect((await post(app.app, { ...body, cancelActiveRun: "yes" })).status).toBe(400);
});
