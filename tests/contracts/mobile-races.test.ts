import { describe, expect, it } from "vitest";

import { inboxItemFromWs4, Ws4InboxItemSchema } from "../../packages/contracts/src/mobile.js";
import { MobileRaceSchema, pickRequestFor, pickWinnerView } from "../../packages/contracts/src/mobile-races.js";

const RACE_ID = "33333333-3333-4333-8333-333333333333";
function entry(id: string, harness: string, model: string | null, state: string, metrics: Partial<Record<string, number | null>> = {}) {
  return {
    id, harness, model, branch: `race/${id}`, nodeId: null, workspaceId: null, tabId: null, state, failure: null,
    metrics: { timeMs: null, costUsd: null, tokens: null, testsPassed: null, testsTotal: null, filesChanged: null, additions: null, deletions: null, ...metrics },
  };
}
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const race = {
  id: RACE_ID, projectId: "matrix-os", task: "Fix flaky reconnect", baseRef: "main", baseCommit: null, testCommand: "bun run test", state: "running",
  winnerEntryId: null, revision: 5, createdAt: "2026-12-09T17:00:00.000Z",
  entries: [
    // The server's order names the runs A–D; the view ranks them (B has the larger diff, so A leads).
    entry(A, "claude", "Opus 5", "done", { testsPassed: 214, testsTotal: 214, additions: 42, deletions: 7, timeMs: 360_000, costUsd: 0.84 }),
    entry(B, "codex", "GPT-5", "done", { testsPassed: 214, testsTotal: 214, additions: 61, deletions: 12, timeMs: 300_000, costUsd: 0.52 }),
    entry(C, "opencode", "GLM", "done", { testsPassed: 212, testsTotal: 214, additions: 38, deletions: 5, timeMs: 420_000, costUsd: 0.09 }),
    entry(D, "pi", "Sonnet", "failed", { timeMs: 600_000, costUsd: 0.31 }),
  ],
};

describe("M4.7 Race result · pick a winner", () => {
  it("ranks finished runs by tests, then diff size, and lets only all-passing runs win", () => {
    const view = pickWinnerView(MobileRaceSchema.parse(race));
    expect(view.title).toBe("Pick a winner");
    expect(view.subtitle).toBe("Fix flaky reconnect · 4 runs");
    expect(view.summary).toBe("3 of 4 runs finished. Ranked by tests, then diff size.");
    expect(view.rows.map((row) => [row.label, row.tag, row.pickable])).toEqual([
      ["Run A · Claude · Opus 5", "Tests pass", true],
      ["Run B · Codex · GPT-5", "Tests pass", true],
      ["Run C · OpenCode · GLM", "2 failing", false],
      ["Run D · Pi · Sonnet", "Can't win", false],
    ]);
    expect(view.rows[0]).toMatchObject({ detail: "214 / 214 tests · +42 −7", meta: "6m · $0.84", pickLabel: "Pick Run A" });
    expect(view.rows[3]).toMatchObject({ detail: "No tests ran", meta: "10m · $0.31" });
    expect(view.waiting).toBeNull();
  });

  it("M4.8: with no finished run there is no winner, and Pick says why", () => {
    const running = { ...race, entries: race.entries.map((item) => ({ ...item, state: "running", metrics: { ...item.metrics, testsPassed: null, testsTotal: null } })) };
    const view = pickWinnerView(MobileRaceSchema.parse(running));
    expect(view.summary).toBe("0 of 4 finished · waiting for the first test run.");
    expect(view.rows.every((row) => !row.pickable && row.tag === "Running")).toBe(true);
    expect(view.waiting).toBe("Pick a winner · waiting for a finished run");
  });

  it("says who won once picked, and asks the computer against the race's revision", () => {
    const picked = pickWinnerView(MobileRaceSchema.parse({ ...race, state: "picked", winnerEntryId: B }));
    expect(picked.winner).toBe("Run B · Codex · GPT-5 won");
    expect(picked.rows.every((row) => !row.pickable)).toBe(true);
    expect(pickRequestFor(MobileRaceSchema.parse(race), A)).toEqual({ raceId: RACE_ID, pick: { entryId: A, baseRevision: 5, confirmNoTests: false } });
  });
});

describe("race Inbox rows", () => {
  it("carry the race they ask about", () => {
    const wire = {
      id: "22222222-2222-4222-8222-222222222222", source: "race", sourceRef: "x", kind: "race_finished", state: "open", revision: 1,
      title: "Race finished · pick a winner", preview: null, harness: null, computerId: null,
      target: { kind: "race", raceId: RACE_ID }, actions: [], suggestedReplies: [], readAt: null, readDevice: null, snoozedUntil: null,
      createdAt: "2026-12-08T02:00:00.000Z", updatedAt: "x", seq: 1,
    };
    expect(inboxItemFromWs4(Ws4InboxItemSchema.parse(wire), null)).toMatchObject({ raceId: RACE_ID });
  });
});
