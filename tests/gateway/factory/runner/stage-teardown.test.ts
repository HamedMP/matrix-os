import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TerminalRef } from "@matrix-os/contracts";
import { createActiveStages, runAgentStage } from "../../../../packages/gateway/src/factory/runner/stage-runtime.js";
import { readReportedUsage, saveReportedUsage } from "../../../../packages/gateway/src/factory/runner/usage.js";

const REF: TerminalRef = { workspaceId: "w_main", tabId: "t_1" };
let home = "";
afterEach(async () => { if (home) await rm(home, { recursive: true, force: true }); });

describe("agent stage whose started write fails", () => {
  // Fault detected: a throwing onStarted (the `started` event write) cleared the active stage but left the full-auto agent running.
  it("ends the tab when onStarted throws", async () => {
    home = await mkdtemp(join(tmpdir(), "factory-start-throws-"));
    const terminal = { start: vi.fn(async () => ({ ref: REF, firstMessageSent: true })), status: vi.fn(async () => "working" as const), screen: vi.fn(async () => String(Math.random())),
      send: vi.fn(async () => undefined), interrupt: vi.fn(async () => undefined), terminate: vi.fn(async () => undefined), findStageTab: vi.fn(async () => undefined), callerStageRun: vi.fn(async () => null) };
    const active = createActiveStages();
    await expect(runAgentStage({
      homePath: home, stageRunId: "stg_startthrows001", stageId: "implement", roleId: "engineer", roleName: "Engineer",
      harness: "claude", model: null, mode: "full_auto", accessSource: "own_login", cwd: home, stageDir: home, relativeStageDir: ".matrix/factory/stg_startthrows001",
      token: "a".repeat(64), output: "commits", budgets: { maxStageMinutes: 60, maxCostUsd: 5, maxTurns: 3, stallMinutes: 15 },
    }, {
      terminal, active, usage: null, emit: async () => undefined,
      onStarted: async () => { throw new Error("db down"); },
      monitorOptions: { pollMs: 5, sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }) }, log: () => undefined,
    })).rejects.toThrow("db down");
    expect(terminal.terminate).toHaveBeenCalledWith(REF);
    expect(active.current()).toBeNull();
  });
});

describe("reported usage baseline", () => {
  // Fault detected: the baseline was truncated then rewritten in place; a crash between the two left a torn file that a reattach
  // read as "nothing reported", so the stage re-sent all earlier usage and the coordinator counted it twice.
  it("replaces the saved baseline atomically and leaves no aside file", async () => {
    home = await mkdtemp(join(tmpdir(), "factory-usage-baseline-"));
    const total = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.25, costBasis: "api_equivalent" as const };
    const file = join(home, "usage-reported.json");
    await writeFile(file, JSON.stringify({ ...total, inputTokens: 1 }));
    const before = await stat(file);
    await saveReportedUsage(home, total);
    // A new file renamed over the old one, never the old one truncated in place.
    expect((await stat(file)).ino).not.toBe(before.ino);
    expect(await readReportedUsage(home)).toEqual(total);
    expect((await readdir(home)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});
