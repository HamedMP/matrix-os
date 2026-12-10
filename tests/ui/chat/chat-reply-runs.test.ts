import { describe, expect, it } from "vitest";
import type { CanonicalChatDetailResponse, CanonicalChatMessage } from "@matrix-os/contracts";
import { chatReplyMetaFor, chatReplyRuns } from "../../../packages/ui/src/chat/chat-reply-runs";
import { createCanonicalChatFixture } from "../../contracts/fixtures/canonical-chat";

// Figma 34.12 / 3b.3 reply meta ("Opus 5 · 14s"): which reply carries it, and where model and time come from.
function detail(state: "completed" | "running" | "failed" | "aborted", replies: Array<{ id: string; seq: number; text: string }>): CanonicalChatDetailResponse {
  const { snapshot } = createCanonicalChatFixture(state);
  const run = { ...snapshot.runs[0]!, startedAt: "2026-12-09T10:00:00.000Z", ...(state === "running" ? {} : { completedAt: "2026-12-09T10:00:14.000Z" }) };
  const messages: CanonicalChatMessage[] = [...snapshot.messages, ...replies.map((reply) => ({
    id: reply.id, chatId: run.chatId, seq: reply.seq, role: "assistant" as const, state: "committed" as const, turnId: run.turnId, runId: run.id,
    parts: reply.text ? [{ type: "text" as const, text: reply.text }] : [{ type: "tool_request" as const, toolCallId: "tool_1", name: "Bash" }],
    createdAt: run.startedAt,
  }))] as CanonicalChatMessage[];
  return { ...snapshot, runs: [run], messages } as unknown as CanonicalChatDetailResponse;
}

const catalog = { revision: "r", drivers: [], instances: [{ id: "codex_fixture", models: [{ id: "gpt-5.6-sol", displayName: "GPT-5.6" }] }] } as never;

describe("chatReplyRuns", () => {
  // Fault: the row sat under a commentary message or a tool step instead of the run's answer.
  it("marks only the last reply with text of a completed run, with its started→completed time", () => {
    const runs = chatReplyRuns(detail("completed", [
      { id: "msg_commentary", seq: 2, text: "Looking at the test." },
      { id: "msg_answer", seq: 3, text: "Fixed: the timer now resets." },
      { id: "msg_tool", seq: 4, text: "" },
    ]));
    expect([...runs.keys()]).toEqual(["msg_answer"]);
    expect(runs.get("msg_answer")).toEqual({ instanceId: "codex_fixture", model: "gpt-5.6-sol", durationMs: 14_000 });
  });

  // Fault: a streaming, failed or stopped run showed a model and a time as if it had answered.
  it("gives a run that is still going, failed or was stopped no reply meta", () => {
    for (const state of ["running", "failed", "aborted"] as const) {
      expect(chatReplyRuns(detail(state, [{ id: "msg_answer", seq: 2, text: "Partial" }])).size).toBe(0);
    }
    expect(chatReplyRuns(null).size).toBe(0);
  });
});

describe("chatReplyMetaFor", () => {
  it("names the model the way the picker does and leaves out a model the catalog does not name", () => {
    const run = { instanceId: "codex_fixture", model: "gpt-5.6-sol", durationMs: 14_000 };
    expect(chatReplyMetaFor(run, catalog)).toEqual({ model: "GPT-5.6", durationMs: 14_000 });
    expect(chatReplyMetaFor({ ...run, model: "unknown-model" }, catalog)).toEqual({ durationMs: 14_000 });
    expect(chatReplyMetaFor(run, null)).toEqual({ durationMs: 14_000 });
    expect(chatReplyMetaFor(undefined, catalog)).toBeNull();
  });
});
