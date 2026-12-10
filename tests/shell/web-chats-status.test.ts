// Outcome: Web Studio's docked Chats rows show the chat's run state (needs you, working, done, failed), as Figma
// 3b.2 `3036:826` does, from the same derivation Electron will use.
// Fault detected (fid-chat, QA :3890): webChats hard-coded every row to "idle", so a chat waiting for an approval
// or one that had just finished looked the same as an old one.
import { describe, expect, it } from "vitest";
import { chatRowStudioStatus } from "../../packages/ui/src/chat/chat-row-status";
import { webChats } from "../../shell/src/components/studio/web-studio-model";

type Attention = "none" | "approval_required" | "input_required" | "failed";
const record = (attention: Attention, running = false) => ({
  chat: { attention, updatedAt: "2026-12-09T21:00:00Z" },
  ...(running ? { activeRun: { runId: "run_1" } } : {}),
}) as never;
const unread = { unread: true, markedUnread: false, version: 1, readThroughSeq: 1, latestIncomingSeq: 2 };
const read = { ...unread, unread: false };

describe("chatRowStudioStatus", () => {
  it("maps attention and run state to the sidebar's status kinds", () => {
    expect(chatRowStudioStatus(record("approval_required", true))).toBe("needs-you");
    expect(chatRowStudioStatus(record("input_required", true))).toBe("needs-you");
    expect(chatRowStudioStatus(record("failed"), unread)).toBe("failed");
    expect(chatRowStudioStatus(record("none", true), unread)).toBe("working");
  });

  it("calls a finished chat with an unseen reply done, and a seen one idle", () => {
    expect(chatRowStudioStatus(record("none"), unread)).toBe("done");
    expect(chatRowStudioStatus(record("none"), read)).toBe("idle");
    expect(chatRowStudioStatus(record("none"))).toBe("idle");
  });
});

describe("webChats status", () => {
  it("carries each chat's status onto its row; rows without a record stay idle", () => {
    const now = Date.parse("2026-12-09T22:00:00Z");
    const rows = webChats([
      { id: "waiting", preview: "Deploy", updatedAt: now - 60_000, canonicalRecord: record("approval_required", true) },
      { id: "finished", preview: "Research", updatedAt: now - 120_000, canonicalRecord: { ...(record("none") as object), readState: unread } as never },
      { id: "plain", preview: "Notes", updatedAt: now - 180_000 },
    ], 50, now);
    expect(rows.map((row) => [row.id, row.status])).toEqual([["waiting", "needs-you"], ["finished", "done"], ["plain", "idle"]]);
  });

  // WS-5 until-reply snoozes: the row carries the gateway's agent reply time, null included; unknown stays unset.
  it("carries the chat's lastReplyAt onto its row when the gateway sent one", () => {
    const now = Date.parse("2026-12-09T22:00:00Z");
    const rows = webChats([
      { id: "replied", preview: "A", updatedAt: now - 60_000, canonicalRecord: { ...(record("none") as object), lastReplyAt: "2026-12-09T21:58:00.000Z" } as never },
      { id: "never", preview: "B", updatedAt: now - 120_000, canonicalRecord: { ...(record("none", true) as object), lastReplyAt: null } as never },
      { id: "older-gateway", preview: "C", updatedAt: now - 180_000, canonicalRecord: record("none") },
    ], 50, now);
    expect(rows.map((row) => row.lastReplyAt)).toEqual(["2026-12-09T21:58:00.000Z", null, undefined]);
    expect(rows[2]).not.toHaveProperty("lastReplyAt");
  });

  // WS-5 Inbox failure subline (Figma 97.9): the row carries the reviewed failure line, generic for unknown codes or
  // odd summaries, and nothing when the latest run did not fail or the gateway does not send it.
  it("carries the latest run's failure reason onto its row, re-validated against reviewed copy", () => {
    const now = Date.parse("2026-12-09T22:00:00Z");
    const failed = (lastFailure: unknown) => ({ ...(record("failed") as object), lastFailure }) as never;
    const rows = webChats([
      { id: "limited", preview: "A", updatedAt: now - 60_000, canonicalRecord: failed({ code: "run_failed", summary: "Usage limit reached. Wait for reset or switch connection." }) },
      { id: "odd", preview: "B", updatedAt: now - 120_000, canonicalRecord: failed({ code: "service_unavailable", summary: "OpenAI 500 at /home/matrix" }) },
      { id: "fine", preview: "C", updatedAt: now - 180_000, canonicalRecord: failed(null) },
      { id: "older-gateway", preview: "D", updatedAt: now - 240_000, canonicalRecord: record("failed") },
    ], 50, now);
    expect(rows.map((row) => row.failureReason)).toEqual([
      "Usage limit reached. Wait for reset or switch connection.", "The agent could not finish. Try again.", undefined, undefined,
    ]);
    expect(rows[2]).not.toHaveProperty("failureReason");
    expect(rows[3]).not.toHaveProperty("failureReason");
  });
});
