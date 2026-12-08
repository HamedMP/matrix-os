import { afterEach, beforeEach, expect, it } from "vitest";
import { sql } from "kysely";
import type { CanonicalChatMessage, CanonicalChatRun, CanonicalChatTurn } from "@matrix-os/contracts";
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
