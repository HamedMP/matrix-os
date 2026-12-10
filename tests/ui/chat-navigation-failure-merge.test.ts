// Outcome (WS-5, ENG-761, Figma 97.9): a failed chat's Inbox subline follows the navigation list's latest-run failure.
// Faults detected: a detail record or stream patch (which never carries the failure) erasing the list's failure; an
// older list record restoring a cleared one; and a chat that started a new run still showing the old failure until the
// next list read.
import { describe, expect, it } from "vitest";
import { mergeChatNavigationRecord, type ChatNavigationRecord } from "../../packages/ui/src/chat-navigation/projection.js";

const at = "2026-12-10T20:00:00.000Z";
const base = {
  chat: {
    id: "chat_failure_1", title: "Research", titleVersion: 0, activityAt: at, lifecycle: "active", attention: "failed",
    revision: 3, messageCount: 2, userState: { readThroughSeq: 0, pinned: false, muted: false }, createdAt: at, updatedAt: at,
  },
} as ChatNavigationRecord;
const failure = { code: "run_failed", summary: "Usage limit reached. Wait for reset or switch connection." } as const;

describe("navigation merges and the latest run's failure", () => {
  it("a detail record leaves the list's failure; a newer list record replaces it; an older one does not", () => {
    const listed = { ...base, lastFailure: failure };
    expect(mergeChatNavigationRecord(listed, { ...base, chat: { ...base.chat, revision: 4 } }).lastFailure).toEqual(failure);
    expect(mergeChatNavigationRecord(listed, { ...base, chat: { ...base.chat, revision: 5 }, lastFailure: null }).lastFailure).toBeNull();
    const cleared = { ...base, chat: { ...base.chat, revision: 5 }, lastFailure: null };
    expect(mergeChatNavigationRecord(cleared, { ...base, chat: { ...base.chat, revision: 2 }, lastFailure: failure }).lastFailure).toBeNull();
  });

  it("clears when a newer record shows a run in progress, since the latest run then has not failed", () => {
    const listed = { ...base, lastFailure: failure };
    const working = { ...base, chat: { ...base.chat, revision: 4, attention: "none" as const }, activeRun: { runId: "run_2", turnId: "cturn_2", status: "running" as const } };
    expect(mergeChatNavigationRecord(listed, working).lastFailure).toBeNull();
  });
});
