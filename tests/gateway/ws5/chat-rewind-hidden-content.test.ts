import { afterEach, beforeEach, expect, it } from "vitest";
import { sql } from "kysely";
import { CanonicalChatDetailResponseSchema, type CanonicalChatMessage, type CanonicalChatRun, type CanonicalChatTurn } from "@matrix-os/contracts";
import { ChatConflictError } from "../../../packages/gateway/src/chat/repository.js";
import { createWs5TestApp } from "./ws5-test-app.js";

const now = "2026-12-08T12:00:00.000Z";
const chatId = "chat_rewind_hidden";
let h: Awaited<ReturnType<typeof createWs5TestApp>>;
beforeEach(async () => {
  h = await createWs5TestApp();
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_rewind_hidden", title: "Budget" });
});
afterEach(async () => { await h?.destroy(); });

function userMessage(seq: number, text: string): CanonicalChatMessage {
  return { id: `msg_hidden_${seq}`, chatId, seq, role: "user", state: "committed", purpose: "ai_request",
    turnId: `cturn_hidden_${seq}`, parts: [{ type: "text", text }], createdAt: now };
}
function turnFor(input: CanonicalChatMessage): CanonicalChatTurn {
  return { id: input.turnId!, chatId, clientRequestId: `req_turn_hidden_${input.seq}`, baseMessageSeq: input.seq - 1,
    inputMessageId: input.id, status: "accepted", createdAt: now, updatedAt: now };
}
function runFor(turn: CanonicalChatTurn, attempt = 1): CanonicalChatRun {
  return {
    id: `run_${turn.id.slice(6)}_${attempt}`, chatId, turnId: turn.id, attempt, driverKind: "codex", instanceId: "codex_default",
    selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
    status: "accepted", historyBoundarySeq: turn.baseMessageSeq,
    capabilitySnapshot: { revision: "catalog_1", rootChat: true, attachments: ["file"], resources: ["file"], tools: ["read"],
      approvals: true, userInput: true, resume: true, cancellation: true, steering: "same_run", worktrees: "optional",
      interactionModes: ["default"], permissionModes: ["supervised"] },
    createdAt: now, updatedAt: now,
  };
}
const revision = async () => (await h.chats.get(h.owner(), chatId))!.chat.revision;

/** One real admitted turn with a recorded activity, an attachment on its input and a failed (retryable) run. */
async function admitFailedTurn(seq: number, text: string) {
  const message = userMessage(seq, text);
  const turn = turnFor(message);
  const run = runFor(turn);
  await h.chats.admitTurn(h.owner(), { chatId, baseRevision: await revision(), message, turn, run });
  await h.chats.appendRunActivities(h.owner(), chatId, run.id, [
    { id: `activity_hidden_${seq}`, chatId, runId: run.id, occurredAt: now, type: "run.status", status: "running" },
  ]);
  await h.chats.finishRun(h.owner(), { chatId, runId: run.id, outcome: "failed", completedAt: now });
  await h.fixture.db.insertInto("chat_attachments").values({
    id: `att_hidden_${seq}`, chat_id: chatId, message_id: message.id, kind: "file", label: `file-${seq}.txt`,
    mime_type: null, size_bytes: null, owner_reference: null, created_at: now,
  }).execute();
  return { message, turn, run };
}

/** A committed reply from `runId`, stored the way run finish leaves it. */
async function insertReply(seq: number, turnId: string, runId: string) {
  await h.fixture.db.insertInto("chat_messages").values({
    id: `msg_hidden_${seq}`, chat_id: chatId, seq, role: "assistant", state: "committed", purpose: "assistant", turn_id: turnId,
    run_id: runId, actor_id: null, parts: JSON.stringify([{ type: "text", text: `reply ${seq}` }]), byte_count: 40,
    search_text: `reply ${seq}`, created_at: now,
  }).execute();
  await sql`UPDATE chats SET message_count = ${seq} WHERE id = ${chatId}`.execute(h.fixture.db);
}

async function rewindThrough(messageId: string, requestId: string) {
  const body = await h.request(`/api/chats/${chatId}/rewind`, "POST", { clientRequestId: requestId, baseRevision: await revision(), throughMessageId: messageId });
  return (body as { rewind: { id: string; revisionAfter: number } }).rewind;
}
const undo = (rewind: { id: string; revisionAfter: number }) =>
  h.request(`/api/chats/${chatId}/rewinds/${rewind.id}/undo`, "POST", { baseRevision: rewind.revisionAfter });
const searchIds = async (query: string) => (await h.chats.search(h.owner(), query)).map((item) => item.chat.id);
const detail = async () => CanonicalChatDetailResponseSchema.parse(await h.request(`/api/chats/${chatId}`, "GET"));

// Fault: after cutting to a user message, detail still includes attempts that ran after that message.
it("hides every pre-rewind attempt after the input, including a failed run with no reply", async () => {
  const first = await admitFailedTurn(1, "quarterly plan");
  const retry = async (attempt: number) => h.chats.admitRetry(h.owner(), {
    chatId, turnId: first.turn.id, clientRequestId: `req_hidden_attempt_${attempt}`, baseRevision: await revision(),
    run: runFor(first.turn, attempt),
  });
  const second = await retry(2);
  await h.chats.appendAssistantDelta(h.owner(), {
    chatId, runId: second.run.id, messageId: "msg_hidden_attempt_two", delta: "partial output", createdAt: now,
  });
  await h.chats.finishRun(h.owner(), { chatId, runId: second.run.id, outcome: "failed", completedAt: now });
  expect((await detail()).runs.map((run) => run.id).sort()).toEqual([first.run.id, second.run.id].sort());

  const rewind = await rewindThrough(first.message.id, "req_rw_first_input");
  const rewound = await detail();
  expect(rewound.messages.map((message) => message.id)).toEqual([first.message.id]);
  expect(rewound.runs).toEqual([]);
  expect(rewound.activities).toEqual([]);

  await undo(rewind);
  const restored = await detail();
  expect(restored.runs.map((run) => run.id).sort()).toEqual([first.run.id, second.run.id].sort());
  expect(restored.activities.map((activity) => activity.id)).toContain("activity_hidden_1");

  await rewindThrough(first.message.id, "req_rw_before_new_retry");
  // The attempt number identifies this retry even if its timestamp matches the original runs.
  const third = await retry(3);
  expect((await detail()).runs.map((run) => run.id)).toEqual([third.run.id]);
});

// Fault: after a partial cut, detail shows tools and requests that followed the retained reply.
it("preserves a run and its earlier activities when rewound to an intermediate reply", async () => {
  const message = userMessage(1, "quarterly plan");
  const turn = turnFor(message);
  const run = runFor(turn);
  await h.chats.admitTurn(h.owner(), { chatId, baseRevision: await revision(), message, turn, run });
  await h.chats.appendRunActivities(h.owner(), chatId, run.id, [
    { id: "activity_hidden_before", chatId, runId: run.id, occurredAt: now, type: "run.status", status: "running" },
  ]);
  const retained = await h.chats.appendAssistantDelta(h.owner(), {
    chatId, runId: run.id, messageId: "msg_hidden_retained_reply", delta: "first reply", createdAt: now,
  });
  // The after-cut activity shares the timestamp, so only the stored activity sequence can distinguish it.
  await h.chats.appendRunActivities(h.owner(), chatId, run.id, [
    { id: "activity_hidden_after", chatId, runId: run.id, occurredAt: now, type: "run.status", status: "running" },
  ]);
  await h.chats.appendAssistantDelta(h.owner(), {
    chatId, runId: run.id, messageId: "msg_hidden_later_reply", delta: "later reply", createdAt: "2026-12-08T12:00:03.000Z",
  });
  await h.chats.finishRun(h.owner(), { chatId, runId: run.id, outcome: "completed", completedAt: "2026-12-08T12:00:04.000Z" });
  expect((await detail()).activities.map((activity) => activity.id)).toEqual(["activity_hidden_before", "activity_hidden_after"]);

  const rewind = await rewindThrough(retained.id, "req_rw_mid_reply");
  const rewound = await detail();
  expect(rewound.messages.map((item) => item.id)).toEqual([message.id, retained.id]);
  expect(rewound.runs.map((item) => item.id)).toEqual([run.id]);
  expect(rewound.activities.map((activity) => activity.id)).toEqual(["activity_hidden_before"]);

  await undo(rewind);
  expect((await detail()).activities.map((activity) => activity.id)).toEqual(["activity_hidden_before", "activity_hidden_after"]);
});

// Fault: export keeps a failed attempt after the cut input, or drops a retained run instead of only its later activity.
it("exports the runs and activities the detail shows after a cut", async () => {
  const exported = async () => {
    const result = (await h.chats.exportChat(h.owner(), chatId))!;
    return { runs: result.runs.map((run) => run.id), activities: result.activities.map((activity) => activity.id) };
  };
  const failed = await admitFailedTurn(1, "quarterly plan");
  const retry = await h.chats.admitRetry(h.owner(), {
    chatId, turnId: failed.turn.id, clientRequestId: "req_export_attempt_2", baseRevision: await revision(), run: runFor(failed.turn, 2),
  });
  await h.chats.appendRunActivities(h.owner(), chatId, retry.run.id, [
    { id: "activity_export_before", chatId, runId: retry.run.id, occurredAt: now, type: "run.status", status: "running" },
  ]);
  const retained = await h.chats.appendAssistantDelta(h.owner(), {
    chatId, runId: retry.run.id, messageId: "msg_export_retained", delta: "first reply", createdAt: now,
  });
  await h.chats.appendRunActivities(h.owner(), chatId, retry.run.id, [
    { id: "activity_export_after", chatId, runId: retry.run.id, occurredAt: now, type: "run.status", status: "running" },
  ]);
  await h.chats.appendAssistantDelta(h.owner(), {
    chatId, runId: retry.run.id, messageId: "msg_export_later", delta: "later reply", createdAt: now,
  });
  await h.chats.finishRun(h.owner(), { chatId, runId: retry.run.id, outcome: "completed", completedAt: now });

  const midReply = await rewindThrough(retained.id, "req_rw_export_mid");
  expect(await exported()).toEqual({ runs: [failed.run.id, retry.run.id], activities: ["activity_hidden_1", "activity_export_before"] });
  await undo(midReply);
  await rewindThrough(failed.message.id, "req_rw_export_input");
  expect(await exported()).toEqual({ runs: [], activities: [] });
});

// Fault: the owner rewinds a sensitive question and chat search still finds the chat by that hidden text.
it("does not find a chat by rewound text, and finds it again after Undo", async () => {
  const first = await admitFailedTurn(1, "quarterly plan");
  await admitFailedTurn(2, "zebracorn salary secret");
  expect(await searchIds("zebracorn")).toEqual([chatId]);
  const rewind = await rewindThrough(first.message.id, "req_rw_search");
  expect(await searchIds("zebracorn")).toEqual([]);
  expect(await searchIds("quarterly")).toEqual([chatId]);
  await undo(rewind);
  expect(await searchIds("zebracorn")).toEqual([chatId]);
});

// Fault: a normal export copies rewound messages, or the turns, runs, activity and attachments that hang off them.
it("exports only the visible transcript and the records that belong to it", async () => {
  const first = await admitFailedTurn(1, "quarterly plan");
  await insertReply(2, first.turn.id, first.run.id);
  const second = await admitFailedTurn(3, "zebracorn salary secret");
  const summary = async () => {
    const exported = (await h.chats.exportChat(h.owner(), chatId))!;
    return {
      messages: exported.messages.map((m) => m.id), turns: exported.turns.map((t) => t.id), runs: exported.runs.map((r) => r.id),
      activities: [...new Set(exported.activities.map((a) => a.runId))], attachments: exported.attachments.map((a) => a.label),
    };
  };
  const everything = {
    messages: ["msg_hidden_1", "msg_hidden_2", "msg_hidden_3"], turns: [first.turn.id, second.turn.id],
    runs: [first.run.id, second.run.id], activities: [first.run.id, second.run.id], attachments: ["file-1.txt", "file-3.txt"],
  };
  expect(await summary()).toEqual(everything);

  // Rewinding to the reply hides the second turn with its run, activity and attachment.
  const afterReply = await rewindThrough("msg_hidden_2", "req_rw_export_1");
  expect(await summary()).toEqual({
    messages: ["msg_hidden_1", "msg_hidden_2"], turns: [first.turn.id], runs: [first.run.id], activities: [first.run.id],
    attachments: ["file-1.txt"],
  });
  await undo(afterReply);
  expect(await summary()).toEqual(everything);

  // Rewinding to the first question also hides the run whose reply is now hidden.
  await rewindThrough("msg_hidden_1", "req_rw_export_2");
  expect(await summary()).toEqual({ messages: ["msg_hidden_1"], turns: [first.turn.id], runs: [], activities: [], attachments: ["file-1.txt"] });
});

// Fault: a window that still shows the rewound turn retries it, and the hidden question runs again.
it("rejects a retry of a rewound turn under the admission lock, and allows it again after Undo", async () => {
  const first = await admitFailedTurn(1, "quarterly plan");
  const second = await admitFailedTurn(2, "zebracorn salary secret");
  const retry = async (requestId: string) => h.chats.admitRetry(h.owner(), {
    chatId, turnId: second.turn.id, clientRequestId: requestId, baseRevision: await revision(), run: runFor(second.turn, 2),
  });
  const rewind = await rewindThrough(first.message.id, "req_rw_retry");
  expect(await h.chats.getTurnRunContext(h.owner(), chatId, second.turn.id)).toBeNull();
  await expect(retry("req_retry_hidden")).rejects.toBeInstanceOf(ChatConflictError);
  const runs = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_runs WHERE turn_id=${second.turn.id}`.execute(h.fixture.db);
  expect(runs.rows[0]?.count).toBe("1");

  await undo(rewind);
  expect((await h.chats.getTurnRunContext(h.owner(), chatId, second.turn.id))?.message.id).toBe(second.message.id);
  expect((await retry("req_retry_restored")).run.attempt).toBe(2);
});

it("expires Undo after a new turn even when its outbox events have been pruned", async () => {
  const first = await admitFailedTurn(1, "first");
  await admitFailedTurn(2, "second");
  const rewind = await rewindThrough(first.message.id, "req_rw_admission_boundary");
  await admitFailedTurn(3, "new work");
  await sql`DELETE FROM chat_outbox WHERE chat_id=${chatId} AND revision > ${rewind.revisionAfter}`.execute(h.fixture.db);
  await expect(undo(rewind)).rejects.toMatchObject({ status: 409 });
  expect(await h.request(`/api/chats/${chatId}/rewinds/latest`, "GET")).toEqual({ latest: null });
});
