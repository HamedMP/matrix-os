import { describe, expect, it } from "vitest";
import type { ActivityInboxItem, InboxCounts } from "@matrix-os/contracts/agents-orchestration";
import { applyInboxItem, applyInboxPage, emptyComputerInbox, summarizeInbox } from "../../../packages/ui/src/agents/inbox-model";

const NOW = Date.parse("2026-12-08T12:00:00.000Z");
const counts = (open: number, seq: number): InboxCounts => ({ needsYou: open, open, byFilter: { all: open, agents: open, rabbits: 0, computers: 0 }, seq });
const item = (overrides: Partial<ActivityInboxItem> = {}): ActivityInboxItem => ({
  id: "a", source: "terminal", sourceRef: "w1:a", kind: "question", state: "open", revision: 1, title: "a", preview: null, harness: null,
  computerId: "main", target: { kind: "none" }, actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null,
  seq: 1, createdAt: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-08T10:00:00.000Z",
  ...overrides,
} as unknown as ActivityInboxItem);

function loaded(items: ActivityInboxItem[], open: number) {
  const state = applyInboxPage({ ...emptyComputerInbox("main", "Main"), connection: "live" }, items, counts(open, 1), NOW, true);
  return { ...state, status: "ready" as const, answeredAt: NOW, connection: "live" as const };
}

// Fault detected (Codex round 3 P2): the cached open count never went down, so once the last item
// was resolved Activity kept saying Loading instead of "caught up".
describe("inbox open count", () => {
  it("goes down when a loaded item resolves, so an empty inbox reads as caught up", () => {
    const after = applyInboxItem(loaded([item()], 1), item({ state: "resolved", revision: 2 }), 2, NOW);
    expect(after.counts?.open).toBe(0);
    expect(summarizeInbox([after])).toEqual({ kind: "caught_up", scope: "single" });
  });

  it("keeps counting server-side rows it has not loaded", () => {
    const after = applyInboxItem(loaded([item()], 3), item({ state: "resolved", revision: 2 }), 2, NOW);
    expect(after.counts?.open).toBe(2);
    expect(summarizeInbox([after])).toEqual({ kind: "loading" });
  });

  it("goes up when a new item arrives", () => {
    const after = applyInboxItem(loaded([item()], 1), item({ id: "b", sourceRef: "w1:b" }), 2, NOW);
    expect(after.counts?.open).toBe(2);
  });
});
