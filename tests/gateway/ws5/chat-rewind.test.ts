import { afterEach, beforeEach, expect, it } from "vitest";
import { sql } from "kysely";
import { CanonicalChatRewindStateSchema, CanonicalRewindChatResponseSchema } from "@matrix-os/contracts";
import { createWs5TestApp, seedChatMessages } from "./ws5-test-app.js";

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let ids: string[];
const chatId = "chat_rewind_main";
beforeEach(async () => {
  h = await createWs5TestApp();
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_rewind_main", title: "Refactor" });
  ids = await seedChatMessages(h.fixture.db, chatId, 10);
});
afterEach(async () => { await h?.destroy(); });

const post = (path: string, body: unknown) => h.app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const revision = async () => (await h.chats.get(h.owner(), chatId))!.chat.revision;
// Raw JSON: one test seeds runs with placeholder capability snapshots that the full detail schema rejects.
const detailTexts = async () => ((await (await h.app.request(`/api/chats/${chatId}`)).json()) as { messages: Array<{ parts: Array<{ text: string }> }> })
  .messages.map((m) => m.parts[0]!.text);

async function seedRun(status: string, withState: boolean) {
  const turnId = `cturn_seed_rewind_main_1`;
  await h.fixture.db.insertInto("chat_runs").values({
    id: `run_${status}_x`, chat_id: chatId, turn_id: turnId, client_request_id: `req_run_${status}`, attempt: status === "running" ? 2 : 1,
    driver_kind: "claude-code", instance_id: "inst_claude", selection: sql`'{"instanceId":"inst_claude","model":"claude-opus-5"}'::jsonb`, interaction_mode: "default", permission_mode: "supervised",
    status, history_boundary_seq: 0, capability_snapshot: sql`'{}'::jsonb`, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  } as never).execute();
  if (withState) {
    await sql`INSERT INTO chat_run_adapter_state (run_id, driver_kind, instance_id, schema_version, state, byte_count)
      VALUES (${`run_${status}_x`}, 'claude-code', 'inst_claude', 1, '{"sessionId":"native-1"}'::jsonb, 24)`.execute(h.fixture.db);
  }
}

// Fault: rewound messages keep showing, the next run resumes the stale native session, or the seq counter breaks.
it("hides every message after the chosen reply, invalidates resume state and keeps the seq counter", async () => {
  await seedRun("failed", true);
  const latestState = () => h.chats.getLatestAdapterStateForChat(h.owner(), { chatId, driverKind: "claude-code", instanceId: "inst_claude", schemaVersion: 1, executionRootFingerprint: null, includeInterrupted: true });
  expect(await latestState()).not.toBeNull();
  const before = await h.chats.get(h.owner(), chatId);
  const response = await post(`/api/chats/${chatId}/rewind`, { clientRequestId: "req_rw_1", baseRevision: before!.chat.revision, throughMessageId: ids[3] });
  expect(response.status).toBe(200);
  // The seeded run's capability snapshot is a placeholder, so read the body without the record schema here.
  const body = await response.json() as { rewind: { hiddenMessages: number }; record: { chat: { messageCount: number } } };
  expect(body.rewind).toMatchObject({ hiddenMessages: 6, throughSeq: 4, status: "applied", revisionAfter: before!.chat.revision + 1 });
  expect(await latestState()).toBeNull();
  await sql`DELETE FROM chat_runs WHERE id='run_failed_x'`.execute(h.fixture.db);
  expect(await detailTexts()).toEqual(["question 1", "answer 2", "question 3", "answer 4"]);
  expect(body.record.chat.messageCount).toBe(before!.chat.messageCount);
  const stored = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_messages WHERE chat_id=${chatId}`.execute(h.fixture.db);
  expect(stored.rows[0]?.count).toBe("10");
});

// Fault: Undo works after a new turn (lost update), or a retried rewind applies twice.
it("undoes until a later rewind applies, and is idempotent by clientRequestId", async () => {
  const base = await revision();
  const first = CanonicalRewindChatResponseSchema.parse(await (await post(`/api/chats/${chatId}/rewind`, { clientRequestId: "req_rw_2", baseRevision: base, throughMessageId: ids[5] })).json());
  const again = CanonicalRewindChatResponseSchema.parse(await (await post(`/api/chats/${chatId}/rewind`, { clientRequestId: "req_rw_2", baseRevision: base, throughMessageId: ids[5] })).json());
  expect(again.rewind.id).toBe(first.rewind.id);
  const state = CanonicalChatRewindStateSchema.parse(await (await h.app.request(`/api/chats/${chatId}/rewinds/latest`)).json());
  expect(state.latest?.id).toBe(first.rewind.id);
  const undo = await post(`/api/chats/${chatId}/rewinds/${first.rewind.id}/undo`, { baseRevision: first.rewind.revisionAfter });
  expect(undo.status).toBe(200);
  expect(await detailTexts()).toHaveLength(10);
  expect(CanonicalChatRewindStateSchema.parse(await (await h.app.request(`/api/chats/${chatId}/rewinds/latest`)).json()).latest).toBeNull();

  const second = CanonicalRewindChatResponseSchema.parse(await (await post(`/api/chats/${chatId}/rewind`, { clientRequestId: "req_rw_3", baseRevision: await revision(), throughMessageId: ids[1] })).json());
  const newer = CanonicalRewindChatResponseSchema.parse(await (await post(`/api/chats/${chatId}/rewind`, {
    clientRequestId: "req_rw_later", baseRevision: await revision(), throughMessageId: ids[0],
  })).json());
  expect((await post(`/api/chats/${chatId}/rewinds/${newer.rewind.id}/undo`, { baseRevision: newer.rewind.revisionAfter })).status).toBe(200);
  const late = await post(`/api/chats/${chatId}/rewinds/${second.rewind.id}/undo`, { baseRevision: second.rewind.revisionAfter });
  expect(late.status).toBe(409);
  expect((await late.json()).error.safeMessage).toContain("can't be undone");
  expect(await detailTexts()).toEqual(["question 1", "answer 2"]);
});

it("keeps Undo available after a chat rename, including on reload", async () => {
  const rewindResponse = await post(`/api/chats/${chatId}/rewind`, {
    clientRequestId: "req_rw_rename", baseRevision: await revision(), throughMessageId: ids[1],
  });
  const { rewind } = CanonicalRewindChatResponseSchema.parse(await rewindResponse.json());
  const renamed = await h.app.request(`/api/chats/${chatId}/title`, {
    method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Renamed during Undo", expectedTitleVersion: 0 }),
  });
  expect(renamed.status).toBe(200);
  expect(await revision()).toBeGreaterThan(rewind.revisionAfter);
  expect(CanonicalChatRewindStateSchema.parse(await h.request(`/api/chats/${chatId}/rewinds/latest`, "GET")).latest?.id).toBe(rewind.id);
  const undo = await post(`/api/chats/${chatId}/rewinds/${rewind.id}/undo`, { baseRevision: rewind.revisionAfter });
  expect(undo.status).toBe(200);
  expect((await h.chats.get(h.owner(), chatId))?.chat.title).toBe("Renamed during Undo");
  expect(await detailTexts()).toHaveLength(10);
});

// Fault: rewind races a newer write or an active run.
it("refuses a stale revision, an active run, the last message, and a rewound target", async () => {
  const base = await revision();
  expect((await post(`/api/chats/${chatId}/rewind`, { clientRequestId: "req_rw_stale", baseRevision: base + 5, throughMessageId: ids[2] })).status).toBe(409);
  expect((await post(`/api/chats/${chatId}/rewind`, { clientRequestId: "req_rw_last", baseRevision: base, throughMessageId: ids[9] })).status).toBe(409);
  await seedRun("running", false);
  const busy = await post(`/api/chats/${chatId}/rewind`, { clientRequestId: "req_rw_busy", baseRevision: base, throughMessageId: ids[2] });
  expect(busy.status).toBe(409);
  expect((await busy.json()).error.code).toBe("chat_busy");
  await sql`UPDATE chat_runs SET status='completed' WHERE id='run_running_x'`.execute(h.fixture.db);
  await post(`/api/chats/${chatId}/rewind`, { clientRequestId: "req_rw_ok", baseRevision: base, throughMessageId: ids[2] });
  const rewoundTarget = await post(`/api/chats/${chatId}/rewind`, { clientRequestId: "req_rw_gone", baseRevision: base + 1, throughMessageId: ids[6] });
  expect(rewoundTarget.status).toBe(409);
  expect(await revision()).toBe(base + 1);
});

// Fault: a fork or another owner sees rewound messages.
it("keeps rewound messages out of forks and away from other owners", async () => {
  const base = await revision();
  await post(`/api/chats/${chatId}/rewind`, { clientRequestId: "req_rw_fork", baseRevision: base, throughMessageId: ids[3] });
  const fork = await post(`/api/chats/${chatId}/fork`, { clientRequestId: "req_fork_after_rw", throughMessageId: ids[3] });
  expect((await fork.json()).copiedMessages).toBe(4);
  expect((await post(`/api/chats/${chatId}/fork`, { clientRequestId: "req_fork_rewound", throughMessageId: ids[7] })).status).toBe(409);
  h.actAs("user_intruder");
  expect((await post(`/api/chats/${chatId}/rewind`, { clientRequestId: "req_rw_intruder", baseRevision: base + 1, throughMessageId: ids[1] })).status).toBe(404);
});

it("validates bodies and refuses file restore until checkpoints ship", async () => {
  const base = await revision();
  expect((await post(`/api/chats/${chatId}/rewind`, { clientRequestId: "req_rw_files", baseRevision: base, throughMessageId: ids[1], restoreFiles: true })).status).toBe(409);
  expect((await post(`/api/chats/${chatId}/rewind`, { clientRequestId: "bad", baseRevision: base, throughMessageId: ids[1] })).status).toBe(400);
  expect((await post(`/api/chats/${chatId}/rewinds/not-an-id/undo`, { baseRevision: base })).status).toBe(400);
  expect((await post(`/api/chats/${chatId}/rewind`, { clientRequestId: "req_rw_pad", baseRevision: base, throughMessageId: ids[1], pad: "x".repeat(5000) })).status).toBe(413);
});
