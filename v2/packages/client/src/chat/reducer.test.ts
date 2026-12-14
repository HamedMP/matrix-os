import { ChatSession, Item, StreamItem, Turn } from "@mos/contracts";
import { describe, expect, test } from "vite-plus/test";

import { applyFrame, applyFrames, emptyChat, pendingApprovals, runningTurn } from "./reducer.ts";

const session = ChatSession.parse({
  id: "ses_one",
  kind: "chat",
  computerId: "cmp_local",
  projectId: null,
  title: "Say ok",
  harness: "claude-code",
  accountId: "acc_local",
  branch: null,
  status: "working",
  updatedAt: "2026-12-14T10:00:00.000Z",
});
const turn = Turn.parse({
  id: "trn_one",
  sessionId: "ses_one",
  selection: { harness: "claude-code", accountId: "acc_local", model: "claude-haiku-5-5", effort: null },
  status: "running",
  startedAt: "2026-12-14T10:00:00.000Z",
  endedAt: null,
  failure: null,
  usage: null,
});
const base = { sessionId: "ses_one", turnId: "trn_one" };
const answer = Item.parse({ ...base, id: "itm_answer", type: "assistant_message", text: "" });
const approval = Item.parse({
  ...base,
  id: "itm_ask",
  type: "approval",
  requestId: "req_one",
  command: "rm -rf build",
  state: "pending",
});

const frames = StreamItem.array().parse([
  { kind: "snapshot", seq: 3, session, turns: [turn], items: [], hasOlder: false },
  { kind: "event", seq: 4, event: { type: "item.updated", item: answer } },
  { kind: "text-delta", seq: 5, itemId: "itm_answer", offset: 0, chunk: "Hel" },
  { kind: "text-delta", seq: 6, itemId: "itm_answer", offset: 3, chunk: "lo" },
  { kind: "synced" },
]);

const textOf = (state: typeof emptyChat) => {
  const item = state.items.find((candidate) => candidate.id === "itm_answer");
  return item?.type === "assistant_message" ? item.text : undefined;
};

describe("chat stream reducer", () => {
  test("builds a transcript from a snapshot, events and deltas", () => {
    const state = applyFrames(emptyChat, frames);
    expect(state.seq).toBe(6);
    expect(state.synced).toBe(true);
    expect(textOf(state)).toBe("Hello");
    expect(runningTurn(state)?.id).toBe("trn_one");
  });

  test("ignores frames it has already applied when a resume replays them", () => {
    const once = applyFrames(emptyChat, frames);
    const replayed = applyFrames(once, frames.slice(1));
    expect(textOf(replayed)).toBe("Hello");
    expect(replayed.seq).toBe(6);
  });

  test("asks for a snapshot when a sequence number is skipped", () => {
    const state = applyFrames(emptyChat, frames.slice(0, 2));
    const gap = applyFrame(
      state,
      StreamItem.parse({ kind: "text-delta", seq: 9, itemId: "itm_answer", offset: 0, chunk: "x" }),
    );
    expect(gap.needsSnapshot).toBe(true);
    expect(textOf(gap)).toBe("");
  });

  test("asks for a snapshot when a delta lands past the end of the text", () => {
    const state = applyFrames(emptyChat, frames.slice(0, 2));
    const gap = applyFrame(
      state,
      StreamItem.parse({ kind: "text-delta", seq: 5, itemId: "itm_answer", offset: 4, chunk: "x" }),
    );
    expect(gap.needsSnapshot).toBe(true);
  });

  test("a later snapshot replaces stale state", () => {
    const state = applyFrames(emptyChat, frames);
    const fresh = applyFrame(state, frames[0] ?? StreamItem.parse({ kind: "synced" }));
    expect(fresh.items).toEqual([]);
    expect(fresh.seq).toBe(3);
  });

  test("tracks an approval from pending to approved", () => {
    const asked = applyFrames(emptyChat, [
      ...frames,
      StreamItem.parse({ kind: "event", seq: 7, event: { type: "item.updated", item: approval } }),
    ]);
    expect(pendingApprovals(asked)).toHaveLength(1);
    const answered = applyFrame(
      asked,
      StreamItem.parse({
        kind: "event",
        seq: 8,
        event: { type: "item.updated", item: { ...approval, state: "approved" } },
      }),
    );
    expect(pendingApprovals(answered)).toHaveLength(0);
    expect(answered.items.map((item) => item.id)).toEqual(["itm_answer", "itm_ask"]);
  });

  test("a finished turn is no longer running", () => {
    const done = applyFrames(emptyChat, [
      ...frames,
      StreamItem.parse({
        kind: "event",
        seq: 7,
        event: { type: "turn.updated", turn: { ...turn, status: "completed", endedAt: "2026-12-14T10:00:05.000Z" } },
      }),
    ]);
    expect(runningTurn(done)).toBeUndefined();
    expect(done.turns).toHaveLength(1);
  });
});
