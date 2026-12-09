import { afterEach, beforeEach, expect, it } from "vitest";
import { sql } from "kysely";
import {
  CanonicalChatDetailResponseSchema, type CanonicalChatMessage, type CanonicalChatRun, type CanonicalChatRunActivity, type CanonicalChatTurn,
} from "@matrix-os/contracts";
import { createWs5TestApp } from "./ws5-test-app.js";

const now = "2026-12-08T12:00:00.000Z";
const chatId = "chat_rewind_cut";
let h: Awaited<ReturnType<typeof createWs5TestApp>>;
beforeEach(async () => {
  h = await createWs5TestApp();
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_rewind_cut", title: "Budget" });
});
afterEach(async () => { await h?.destroy(); });

const revision = async () => (await h.chats.get(h.owner(), chatId))!.chat.revision;

/** One admitted Turn with an accepted Run, ready for activity and replies. `n` numbers later Turns after `baseMessageSeq`. */
async function admit(n = 1, baseMessageSeq = 0) {
  const message: CanonicalChatMessage = { id: n === 1 ? "msg_cut_input" : `msg_cut_input_${n}`, chatId, seq: baseMessageSeq + 1,
    role: "user", state: "committed", purpose: "ai_request",
    turnId: `cturn_cut_${n}`, parts: [{ type: "text", text: "quarterly plan" }], createdAt: now };
  const turn: CanonicalChatTurn = { id: `cturn_cut_${n}`, chatId, clientRequestId: `req_turn_cut_${n}`, baseMessageSeq,
    inputMessageId: message.id, status: "accepted", createdAt: now, updatedAt: now };
  const run: CanonicalChatRun = {
    id: `run_cut_${n}`, chatId, turnId: turn.id, attempt: 1, driverKind: "codex", instanceId: "codex_default",
    selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
    status: "accepted", historyBoundarySeq: baseMessageSeq,
    capabilitySnapshot: { revision: "catalog_1", rootChat: true, attachments: ["file"], resources: ["file"], tools: ["read"],
      approvals: true, userInput: true, resume: true, cancellation: true, steering: "same_run", worktrees: "optional",
      interactionModes: ["default"], permissionModes: ["supervised"] },
    createdAt: now, updatedAt: now,
  };
  await h.chats.admitTurn(h.owner(), { chatId, baseRevision: await revision(), message, turn, run });
  return run.id;
}

const status = (runId: string, id: string): CanonicalChatRunActivity =>
  ({ id, chatId, runId, occurredAt: now, type: "run.status", status: "running" });
const tool = (runId: string, status: "running" | "completed", preview: string): CanonicalChatRunActivity =>
  ({ id: "activity_cut_tool", chatId, runId, occurredAt: now, type: "agent.activity", activityId: "tool_cut", kind: "command",
    label: "Run command", status, preview, previewKind: "command" });
const reply = (runId: string, messageId: string, delta: string) =>
  h.chats.appendAssistantDelta(h.owner(), { chatId, runId, messageId, delta, createdAt: now });
const finish = (runId: string) => h.chats.finishRun(h.owner(), { chatId, runId, outcome: "completed", completedAt: now });

async function rewindThrough(messageId: string, requestId: string) {
  const body = await h.request(`/api/chats/${chatId}/rewind`, "POST", { clientRequestId: requestId, baseRevision: await revision(), throughMessageId: messageId });
  return (body as { rewind: { id: string; revisionAfter: number } }).rewind;
}
const undo = (rewind: { id: string; revisionAfter: number }) =>
  h.request(`/api/chats/${chatId}/rewinds/${rewind.id}/undo`, "POST", { baseRevision: rewind.revisionAfter });

/** What detail and export show of the Chat's runs and activity, side by side. */
async function views() {
  const detail = CanonicalChatDetailResponseSchema.parse(await h.request(`/api/chats/${chatId}`, "GET"));
  const exported = (await h.chats.exportChat(h.owner(), chatId))!;
  const summary = (runs: CanonicalChatRun[], activities: CanonicalChatRunActivity[]) => ({
    runs: runs.map((run) => run.id),
    activities: activities.map((activity) => activity.type === "agent.activity" ? `${activity.id}:${activity.status}` : activity.id),
  });
  return { detail: summary(detail.runs, detail.activities), export: summary(exported.runs, exported.activities) };
}

// Fault: an attachment-only reply has no activity sequence, so detail shows the Run's later tools while export drops the Run.
it("cuts a Run at an attachment-only reply the same way in detail and export", async () => {
  const runId = await admit();
  await h.chats.appendRunActivities(h.owner(), chatId, runId, [status(runId, "activity_cut_before")]);
  const attached = await h.chats.appendAssistantAttachment(h.owner(), {
    chatId, runId, messageId: "msg_cut_attached", createdAt: now,
    attachment: { id: "att_cut_chart", kind: "image", label: "chart.png", path: "files/chart.png", mimeType: "image/png" },
  });
  await h.chats.appendRunActivities(h.owner(), chatId, runId, [status(runId, "activity_cut_after")]);
  await reply(runId, "msg_cut_later", "later reply");
  await finish(runId);

  const rewind = await rewindThrough(attached.id, "req_rw_cut_attached");
  const cut = { runs: [runId], activities: ["activity_cut_before"] };
  expect(await views()).toEqual({ detail: cut, export: cut });
  await undo(rewind);
  const all = { runs: [runId], activities: ["activity_cut_before", "activity_cut_after"] };
  expect(await views()).toEqual({ detail: all, export: all });
});

// Fault: a reply stored before activity sequences existed lets detail show the Run's later activity while export drops the Run.
it("hides all of a Run's activity at a cut to a reply with no stored sequence, in detail and export", async () => {
  const runId = await admit();
  await h.chats.appendRunActivities(h.owner(), chatId, runId, [status(runId, "activity_cut_before")]);
  const retained = await reply(runId, "msg_cut_legacy", "first reply");
  await h.chats.appendRunActivities(h.owner(), chatId, runId, [status(runId, "activity_cut_after")]);
  await reply(runId, "msg_cut_later", "later reply");
  await finish(runId);
  // Rows written before the column existed carry no sequence, so nothing proves which activity preceded them.
  await sql`UPDATE chat_messages SET run_activity_seq = NULL WHERE chat_id = ${chatId}`.execute(h.fixture.db);

  const rewind = await rewindThrough(retained.id, "req_rw_cut_legacy");
  const cut = { runs: [runId], activities: [] };
  expect(await views()).toEqual({ detail: cut, export: cut });
  await undo(rewind);
  const all = { runs: [runId], activities: ["activity_cut_before", "activity_cut_after"] };
  expect(await views()).toEqual({ detail: all, export: all });
});

// Fault: a tool that started before the retained reply and finished after it either shows its post-cut result after
// the rewind, or vanishes from the work log because its rewrite overwrote the state it had at the cut.
it("shows an activity rewritten after the retained reply as it was at the cut, and its final state on Undo", async () => {
  const runId = await admit();
  await h.chats.appendRunActivities(h.owner(), chatId, runId, [status(runId, "activity_cut_before"), tool(runId, "running", "ls")]);
  const retained = await reply(runId, "msg_cut_retained", "first reply");
  for (const step of ["ls -> 1", "ls -> 2", "ls -> 3"]) {
    await h.chats.appendRunActivities(h.owner(), chatId, runId, [{ ...tool(runId, "running", "ls"), status: "partial", preview: step }]);
  }
  await h.chats.appendRunActivities(h.owner(), chatId, runId, [tool(runId, "completed", "ls -> later output")]);
  await reply(runId, "msg_cut_later", "later reply");
  await finish(runId);

  const rewind = await rewindThrough(retained.id, "req_rw_cut_rewritten");
  const cut = { runs: [runId], activities: ["activity_cut_before", "activity_cut_tool:running"] };
  expect(await views()).toEqual({ detail: cut, export: cut });
  const atCut = (await h.chats.exportChat(h.owner(), chatId))!.activities.find((activity) => activity.id === "activity_cut_tool");
  expect(atCut).toMatchObject({ status: "running", preview: "ls" });
  // Only the state a reply could cut to is kept: rewrites between two replies store no extra version.
  const versions = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_run_event_versions
    WHERE event_id = 'activity_cut_tool'`.execute(h.fixture.db);
  expect(versions.rows[0]?.count).toBe("1");
  await undo(rewind);
  const all = { runs: [runId], activities: ["activity_cut_before", "activity_cut_tool:completed"] };
  expect(await views()).toEqual({ detail: all, export: all });
});

// Fault: a rewritten activity moves the shared counter, so a later new activity reuses a sequence at or below the stamp.
it("keeps activity recorded after a rewrite and after the retained reply out of the cut", async () => {
  const runId = await admit();
  await h.chats.appendRunActivities(h.owner(), chatId, runId, [tool(runId, "running", "ls")]);
  await h.chats.appendRunActivities(h.owner(), chatId, runId, [tool(runId, "completed", "ls -> output")]);
  const retained = await reply(runId, "msg_cut_retained", "first reply");
  await h.chats.appendRunActivities(h.owner(), chatId, runId, [status(runId, "activity_cut_after")]);
  await reply(runId, "msg_cut_later", "later reply");
  await finish(runId);

  await rewindThrough(retained.id, "req_rw_cut_after_rewrite");
  const cut = { runs: [runId], activities: ["activity_cut_tool:completed"] };
  expect(await views()).toEqual({ detail: cut, export: cut });
});

// Fault: every hidden message belongs to a later Run, so the cut records no activity boundary for the retained reply's Run
// and its activity after that reply stays visible.
it("hides the retained Run's post-reply activity when only a later Run's messages are rewound", async () => {
  const first = await admit();
  await h.chats.appendRunActivities(h.owner(), chatId, first, [status(first, "activity_cut_before")]);
  const retained = await reply(first, "msg_cut_only_reply", "only reply");
  await h.chats.appendRunActivities(h.owner(), chatId, first, [status(first, "activity_cut_after")]);
  await finish(first);
  const second = await admit(2, retained.seq);
  await reply(second, "msg_cut_second_reply", "second reply");
  await finish(second);

  const rewind = await rewindThrough(retained.id, "req_rw_cut_other_run");
  const cut = { runs: [first], activities: ["activity_cut_before"] };
  expect(await views()).toEqual({ detail: cut, export: cut });
  await undo(rewind);
  const restored = await views();
  const all = { runs: [first, second], activities: ["activity_cut_before", "activity_cut_after"] };
  for (const view of [restored.detail, restored.export]) expect({ ...view, runs: [...view.runs].sort() }).toEqual(all);
});
