import { describe, expect, it } from "vitest";
import { applyCanonicalChatContent } from "../../packages/ui/src/canonical-chat-content.js";
import type { CanonicalChatDetailResponse, CanonicalChatMessage } from "@matrix-os/contracts";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat.js";

const initial: CanonicalChatDetailResponse = {
  record: { chat: {
    id: "chat_content", ownerScope: { type: "personal", ownerId: "owner_test" },
    title: "Content", lifecycle: "active", attention: "none", revision: 1, messageCount: 0,
    createdAt: "2026-09-06T00:00:00.000Z", updatedAt: "2026-09-06T00:00:00.000Z",
  } }, messages: [], turns: [], runs: [], activities: [],
};
const message: CanonicalChatMessage = {
  id: "msg_stream", chatId: "chat_content", seq: 1, role: "assistant", state: "pending",
  parts: [{ type: "text", text: "hello" }], createdAt: "2026-09-06T00:00:00.000Z",
};
function frame(revision: number, offset: number, text: string) {
  return {
    type: "chat.content" as const,
    event: { cursor: revision, revision, chatId: "chat_content", eventType: "run.message" as const,
      createdAt: "2026-09-06T00:00:00.000Z" },
    content: { record: { ...initial.record, chat: { ...initial.record.chat, revision, messageCount: 1 } },
      messageDelta: { message: { ...message, parts: [{ type: "text" as const, text }] }, partIndex: 0, offset },
    },
  };
}
describe("canonical Chat content reducer", () => {
  it("slides a full projection window instead of forcing a snapshot for every new item", () => {
    const full = { ...initial,
      runs: [{ ...createCanonicalChatFixture("running").snapshot.runs[0]!, id: "run_test", chatId: "chat_content" }],
      messages: Array.from({ length: 200 }, (_, i) => ({ ...message, id: `msg_${i}`, seq: i + 1, runId: "run_test" })),
      activities: Array.from({ length: 500 }, (_, i) => ({ id: `activity_${i}`, chatId: "chat_content",
        runId: "run_test", type: "run.status" as const, status: "running" as const,
        occurredAt: initial.record.chat.createdAt, sequence: i + 1 })),
    };
    const update = frame(2, 0, "next");
    update.content.messageDelta.message.seq = 201;
    const next = applyCanonicalChatContent(full, { ...update, content: { ...update.content,
      activities: [{ ...full.activities[0]!, id: "activity_next", sequence: 501 }],
    } })!;
    expect(next).not.toBeNull();
    expect(next.messages).toHaveLength(200);
    expect(next.messages[0]?.seq).toBe(2);
    expect(next.nextBeforeSeq).toBe(2);
    expect(next.activities).toHaveLength(500);
    expect(next.activities.at(-1)?.id).toBe("activity_next");
    expect(full.messages[0]?.seq).toBe(1);
  });
  it("retains turn identity for an older input still visible in a live transcript", () => {
    const inputs: CanonicalChatMessage[] = Array.from({ length: 100 }, (_, index) => ({
      ...message, id: `msg_input_${index}`, turnId: `cturn_input_${index}`, seq: index + 1,
      role: "user", purpose: "ai_request", state: "committed",
    }));
    const turn = createCanonicalChatFixture("running").snapshot.turns[0]!;
    const turns = inputs.map((input, index) => ({ ...turn, chatId: input.chatId, id: input.turnId!,
      inputMessageId: input.id, clientRequestId: index === 0 ? `req_slack_summary_${"a".repeat(40)}` : `req_input_${index}`,
      createdAt: new Date(Date.parse(input.createdAt) + index * 1000).toISOString(),
    }));
    const newTurn = { ...turns.at(-1)!, id: "cturn_input_next", inputMessageId: "msg_input_next",
      clientRequestId: "req_input_next", createdAt: "2026-09-06T00:02:00.000Z" };
    const { messageDelta: _messageDelta, ...record } = frame(2, 0, "next").content;
    const next = applyCanonicalChatContent({ ...initial, messages: inputs, turns }, {
      ...frame(2, 0, "next"), content: { ...record, turns: [newTurn],
        messages: [{ ...inputs.at(-1)!, id: newTurn.inputMessageId, turnId: newTurn.id, seq: 101 }],
      },
    });
    expect(next?.messages[0]?.id).toBe(inputs[0]?.id);
    expect(next?.turns.find(({ inputMessageId }) => inputMessageId === inputs[0]?.id)?.clientRequestId).toBe(turns[0]?.clientRequestId);
  });
  it("removes activities whose last associated message leaves the visible window", () => {
    const full = { ...initial,
      runs: ["run_old", "run_test"].map((id) => ({ ...createCanonicalChatFixture("running").snapshot.runs[0]!, id, chatId: "chat_content" })),
      messages: Array.from({ length: 200 }, (_, i) => ({ ...message, id: `msg_${i}`, seq: i + 1,
        runId: i === 0 ? "run_old" : "run_test" })),
      activities: [{ id: "activity_old", chatId: "chat_content", runId: "run_old",
        type: "run.status" as const, status: "failed" as const, occurredAt: initial.record.chat.createdAt }],
    };
    const update = frame(2, 0, "next");
    update.content.messageDelta.message.seq = 201;
    expect(applyCanonicalChatContent(full, update)?.activities).toEqual([]);
  });
  it("applies and deduplicates streamed text without a snapshot request or mutating existing state", () => {
    const first = applyCanonicalChatContent(initial, frame(2, 0, "hello"))!;
    const second = applyCanonicalChatContent(first, frame(3, 5, " world"))!;
    expect(second.messages[0]?.parts).toEqual([{ type: "text", text: "hello world" }]);
    expect(first.messages[0]?.parts).toEqual([{ type: "text", text: "hello" }]);
    expect(initial.messages).toEqual([]);
    expect(applyCanonicalChatContent(second, frame(3, 5, " world"))).toBe(second);
  });
  it("requests recovery for missing content instead of silently producing a broken transcript", () => {
    expect(applyCanonicalChatContent(initial, frame(3, 5, " world"))).toBeNull();
  });
  it("applies Chat metadata edits with unchanged message count without a snapshot request", () => {
    const update = frame(2, 0, "");
    const next = applyCanonicalChatContent(initial, {
      ...update,
      event: { ...update.event, eventType: "chat.updated" },
      content: { record: { chat: { ...initial.record.chat, revision: 2, title: "Renamed" } }, messages: [] },
    });
    expect(next?.record.chat.title).toBe("Renamed");
    expect(next?.messages).toEqual([]);
  });
  it("ignores another Chat and snapshots already newer than a replayed event", () => {
    expect(applyCanonicalChatContent(initial, { ...frame(2, 0, "hello"), event: {
      ...frame(2, 0, "hello").event, chatId: "chat_other",
    } })).toBe(initial);
    expect(applyCanonicalChatContent(initial, frame(1, 0, "old"))).toBe(initial);
  });
});
