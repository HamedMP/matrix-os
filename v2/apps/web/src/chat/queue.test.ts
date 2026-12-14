import { ChatError, emptyChat, type SendMessageInput } from "@mos/client/chat";
import { ChatSession, Selection, Turn, TurnId } from "@mos/contracts";
import { expect, test, vi } from "vite-plus/test";

import { FollowUpQueue } from "./queue";

const selection = Selection.parse({ harness: "codex", accountId: "acc_local", model: "gpt-6-luna", effort: "low" });
const at = "2026-12-14T10:00:00.000Z";
const session = ChatSession.parse({
  ...selection,
  id: "ses_a",
  kind: "chat",
  computerId: "cmp_this",
  projectId: null,
  title: "Draft",
  branch: null,
  status: "done",
  updatedAt: at,
});
const sessionId = session.id;
const state = (id: string, status = "completed") => ({
  ...emptyChat,
  synced: true,
  session,
  turns: [
    Turn.parse({
      id,
      sessionId,
      selection,
      status,
      startedAt: at,
      endedAt: status === "running" ? null : at,
      failure: null,
      usage: null,
    }),
  ],
});
const message = (text: string): SendMessageInput => ({
  sessionId,
  text,
  selection,
  attachments: [],
  clientRequestId: crypto.randomUUID(),
});
const setup = () => {
  let value = "";
  const store = {
    read: () => value || null,
    write: (data: string) => {
      value = data;
    },
  };
  const queue = new FollowUpQueue(store);
  const first = message("First");
  queue.add(first);
  queue.add(message("Second"));
  const sendMessage = vi.fn(async (item: SendMessageInput) => ({
    sessionId: item.sessionId,
    turnId: TurnId.parse("trn_next"),
  }));
  return { queue, first, store, port: { sendMessage } };
};

test("a double effect and delayed stream cannot deliver two follow-ups in the same gap", async () => {
  const { queue, port } = setup();
  const advance = () => queue.advance(sessionId, state("trn_previous"), port);
  await Promise.all([advance(), advance()]);
  await advance();
  await queue.advance(sessionId, state("trn_next", "running"), port);
  expect(port.sendMessage).toHaveBeenCalledTimes(1);
  await queue.advance(sessionId, state("trn_next"), port);
  expect(port.sendMessage.mock.calls.map(([item]) => item.text)).toEqual(["First", "Second"]);
  expect(queue.get(sessionId).items).toHaveLength(0);
});

test("interrupt, reload and uncertain delivery keep the queued message and retry the same receipt", async () => {
  const { queue, first, store, port } = setup();
  await queue.advance(sessionId, state("trn_a", "interrupted"), port);
  expect(queue.get(sessionId).paused).toBeTruthy();
  const restored = new FollowUpQueue(store);
  const latest = state("trn_a");
  await restored.advance(sessionId, latest, port);
  expect(port.sendMessage).not.toHaveBeenCalled();
  port.sendMessage.mockRejectedValueOnce(new ChatError("timeout", "Timeout"));
  await restored.advance(sessionId, latest, port, true);
  expect(restored.get(sessionId).items[0]).toEqual(first);
  await restored.advance(sessionId, latest, port, true);
  expect(port.sendMessage.mock.calls).toEqual([[first], [first]]);
});

test("editing preserves order and cancellation removes only that entry", () => {
  const { queue, first } = setup();
  queue.change(first, "Edited");
  expect(queue.get(sessionId).items.map((item) => item.text)).toEqual(["Edited", "Second"]);
  const edited = queue.get(sessionId).items[0];
  if (!edited) throw new Error("Missing edit");
  expect(edited.clientRequestId).not.toBe(first.clientRequestId);
  queue.change(edited, null);
  expect(queue.get(sessionId).items.map((item) => item.text)).toEqual(["Second"]);
});
