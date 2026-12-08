// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MergeRaceResult, Race, RaceDiff } from "@matrix-os/contracts/agents-orchestration";
import { MergeHunksPanel } from "../../../packages/ui/src/agents/MergeHunksPanel";
import type { AgentsClient } from "../../../packages/ui/src/agents/agents-client";

const A = "00000000-0000-4000-8000-0000000008aa";
const B = "00000000-0000-4000-8000-0000000008bb";
const hunk = (id: string, oldStart: number, line: string) => ({ id: id.padEnd(16, "0"), oldStart, oldLines: 3, newStart: oldStart, newLines: 3, additions: 1, deletions: 1, lines: [" ctx", `-old ${oldStart}`, `+${line}`], truncated: false });
const DIFF: RaceDiff = {
  files: [{ path: "src/app.ts", entries: [{ entryId: A, hunks: [hunk("aa", 1, "from A")] }, { entryId: B, hunks: [hunk("bb", 1, "from B"), hunk("bc", 14, "far from B")] }] }],
  unavailableEntryIds: [],
};
const RACE = {
  id: "00000000-0000-4000-8000-000000000800", projectId: "app", task: "fix", baseRef: "main", baseCommit: "a".repeat(40), testCommand: null, state: "finished",
  winnerEntryId: null, mergedBranch: null, revision: 2, createdAt: "2026-12-08T08:00:00.000Z",
  entries: [{ id: A, harness: "claude" }, { id: B, harness: "codex" }],
} as unknown as Race;

// Fault detected (RAC-7, 5.3d merge): picks lost, an overlap merged silently, or a merge
// sent with nothing selected.
describe("merge the best parts (5.3d)", () => {
  afterEach(cleanup);

  it("shows each racer's hunks per file, marks overlapping picks as the conflict, then merges a clean selection", async () => {
    const results: MergeRaceResult[] = [
      { state: "conflict", conflicts: [{ path: "src/app.ts", hunks: [{ entryId: A, hunkId: "aa".padEnd(16, "0") }, { entryId: B, hunkId: "bb".padEnd(16, "0") }] }] },
      { state: "merged", branch: "race/000000/merged", commit: "c".repeat(40) },
    ];
    const merge = vi.fn(async () => results.shift()!);
    const client = { races: { diff: vi.fn(async () => DIFF), merge } } as unknown as AgentsClient;
    render(<MergeHunksPanel client={client} race={RACE} onClose={() => undefined} onMerged={() => undefined} />);
    expect(await screen.findByText("src/app.ts")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Merge selected" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Claude · src/app.ts:1" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Codex · src/app.ts:1" }));
    fireEvent.click(screen.getByRole("button", { name: "Merge selected" }));
    expect(await screen.findByText(/overlap in src\/app.ts/i)).toBeInTheDocument();
    expect(screen.getAllByTestId("hunk-conflict")).toHaveLength(2);
    fireEvent.click(screen.getByRole("checkbox", { name: "Codex · src/app.ts:1" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Codex · src/app.ts:14" }));
    fireEvent.click(screen.getByRole("button", { name: "Merge selected" }));
    expect(await screen.findByText("Merged into race/000000/merged")).toBeInTheDocument();
    expect(merge.mock.calls[1]![1]).toEqual({ hunks: [{ entryId: A, hunkId: "aa".padEnd(16, "0") }, { entryId: B, hunkId: "bc".padEnd(16, "0") }] });
  });

  it("says when a racer's changes cannot be read instead of showing no changes", async () => {
    const client = { races: { diff: vi.fn(async () => ({ files: [], unavailableEntryIds: [B] })), merge: vi.fn() } } as unknown as AgentsClient;
    render(<MergeHunksPanel client={client} race={RACE} onClose={() => undefined} onMerged={() => undefined} />);
    expect(await screen.findByText("Codex: changes unavailable")).toBeInTheDocument();
  });
});
