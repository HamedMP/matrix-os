import { describe, expect, it } from "vitest";
import type { ProgramSummary } from "@matrix-os/contracts/agents-mission";
import { boardFooter, layerBar, placements, programLine, programPills, workerTask } from "./board-model";
import { planIdOf } from "./board-data";

const program: ProgramSummary = {
  id: "p1", name: "Studio v2 launch", goalCount: 17, agentCount: 41, computerCount: 3,
  counts: { on_track: 11, stalled: 2, needs_you: 3, failed: 1, done: 4 }, githubConnected: true,
};

describe("goal plan computer ids", () => {
  it("names computers that share a mission id by their slot, so a plan never lists one id twice", () => {
    const fleet = [
      { slot: "primary", computerId: "studio-qa", name: "Main", state: "ok" as const, line: "", queued: 0 },
      { slot: "owned-9a7e0001", computerId: "studio-qa", name: "QA Laptop", state: "ok" as const, line: "", queued: 0 },
      { slot: "gone", computerId: null, name: "Gone", state: "offline" as const, line: "", queued: 0 },
    ];
    expect(fleet.map((tile) => planIdOf(tile, fleet))).toEqual(["studio-qa", "owned-9a7e0001", null]);
  });
});

describe("Agents › Board model (85.1)", () => {
  it("reads the program header the way Figma writes it", () => {
    expect(programLine(program)).toBe("space · 17 goals · 41 agents on 3 computers");
    // A summary that lags its goals: the header counts what the rows show.
    const lagging = { ...program, goalCount: 0, agentCount: 0, computerCount: 1 };
    expect(programLine(lagging, [{ agentCount: 3 }, { agentCount: 1 }])).toBe("space · 2 goals · 4 agents on 1 computer");
    // Goals planned but no live agent yet (QA: rows "3 agents · 1 computer" are the planned team).
    expect(programLine(lagging, [{ agentCount: 0 }, { agentCount: 0 }])).toBe("space · 2 goals · no agents running yet");
    expect(programPills(program).map((pill) => pill.label)).toEqual(["11 on track", "2 stalled", "3 need you", "1 failed"]);
    expect(programPills({ ...program, counts: { on_track: 1, stalled: 0, needs_you: 0, failed: 0, done: 0 } })).toHaveLength(1);
  });

  it("colours the layers bar by goal state and never divides by zero", () => {
    expect(layerBar({ layersDone: 2, layersPlanned: 5, state: "stalled" })).toEqual({ pct: 40, tone: "needs-you" });
    expect(layerBar({ layersDone: 0, layersPlanned: 0, state: "on_track" })).toEqual({ pct: 0, tone: "working" });
  });

  it("writes the footer with the hidden goals, done count and GitHub freshness", () => {
    expect(boardFooter(8, program, "2m")).toBe("+9 goals · 4 done · GitHub 2m ago");
    expect(boardFooter(1, { ...program, goalCount: 1, githubConnected: false, counts: { ...program.counts, done: 0 } }, null)).toBe("GitHub not connected");
  });

  it("places every planned agent round-robin across the chosen computers, labelled with the goal, at most 16", () => {
    const plan = { title: "WS-9 Desktop, files!", computerIds: ["primary", "laptop"], agentMix: [{ harness: "claude" as const, count: 2 }, { harness: "codex" as const, count: 1 }], project: "matrix-os" };
    const placed = placements("g1", plan);
    expect(placed.map((p) => [p.computer, p.harness, p.name])).toEqual([
      ["primary", "claude", "ws-9-desktop-files-1"], ["laptop", "claude", "ws-9-desktop-files-2"], ["primary", "codex", "ws-9-desktop-files-3"],
    ]);
    expect(placed[0]!.labels).toEqual({ goal: "g1", project: "matrix-os" });
    expect(placements("g", { ...plan, agentMix: [{ harness: "pi", count: 8 }, { harness: "claude", count: 8 }, { harness: "codex", count: 8 }] })).toHaveLength(16);
    expect(workerTask(plan, 0, 3)).toContain("worker 1 of 3");
  });
});
