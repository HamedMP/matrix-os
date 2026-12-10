import { describe, expect, it } from "vitest";

import { inboxSegmentSections, needsYouCount, type MergedInbox, type MergedInboxItem } from "../../packages/contracts/src/mobile.js";

const NOW = new Date(2026, 11, 8, 15, 0).getTime();
const item = (id: string, state: MergedInboxItem["state"], minutesAgo: number): MergedInboxItem => ({
  id, source: "agents", kind: state === "needs_you" ? "approval" : "info", state, title: id, actor: { name: "fix-ci" },
  createdAt: NOW - minutesAgo * 60_000, revision: 1, computerId: "a:primary", computerLabel: "Main computer",
});
const merged = (needsYou: MergedInboxItem[], earlier: MergedInboxItem[]): MergedInbox => ({ needsYou, earlier, answered: 1, unreachable: [], unsupported: [], partial: [] });

describe("M4.1 Inbox segments (Figma 3219:4018)", () => {
  const inbox = merged(
    [item("approve", "needs_you", 12), item("answer", "needs_you", 2)],
    [item("e2e finished", "done", 18), item("ci failed", "failed", 40), item("yesterday", "done", 60 * 20)],
  );

  it("Needs you: oldest first under 'Needs you · N', then what happened earlier today", () => {
    expect(inboxSegmentSections(inbox, "needs_you", NOW).map((s) => ({ title: s.title, trailing: s.trailing, ids: s.items.map((i) => i.id) }))).toEqual([
      { title: "Needs you · 2", trailing: "Oldest first", ids: ["approve", "answer"] },
      { title: "Earlier today", trailing: null, ids: ["e2e finished", "ci failed"] },
    ]);
  });

  it("Activity: everything, newest first", () => {
    expect(inboxSegmentSections(inbox, "activity", NOW).flatMap((s) => s.items.map((i) => i.id))).toEqual(["answer", "approve", "e2e finished", "ci failed", "yesterday"]);
  });

  it("Done: only finished items, newest first", () => {
    expect(inboxSegmentSections(inbox, "done", NOW).flatMap((s) => s.items.map((i) => i.id))).toEqual(["e2e finished", "yesterday"]);
  });

  it("leaves out empty sections", () => {
    expect(inboxSegmentSections(merged([], []), "needs_you", NOW)).toEqual([]);
  });

  it("counts every row under Needs you, so the badge, header and section agree (QA phone receipt c12cf3d727)", () => {
    const withRetry = merged([item("approve", "needs_you", 12), item("stuck", "stalled", 8), item("claude failed", "failed", 5)], []);
    expect(needsYouCount(withRetry)).toBe(3);
    expect(inboxSegmentSections(withRetry, "needs_you", NOW)[0]?.title).toBe("Needs you · 3");
  });
});
