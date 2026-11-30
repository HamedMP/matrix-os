import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TerminalRef } from "@matrix-os/contracts";
import { createActiveStages, runAgentStage } from "../../../../packages/gateway/src/factory/runner/stage-runtime.js";

const REF: TerminalRef = { workspaceId: "w_main", tabId: "t_1" };
let home = "";
afterEach(async () => { if (home) await rm(home, { recursive: true, force: true }); });

describe("agent stage cancelled while its tab starts", () => {
  it("ends the tab and reports cancelled when the inbox row was closed before the stage went active", async () => {
    home = await mkdtemp(join(tmpdir(), "factory-cancel-race-"));
    const terminal = {
      start: vi.fn(async () => ({ ref: REF, firstMessageSent: true })),
      status: vi.fn(async () => "working" as const),
      screen: vi.fn(async () => String(Math.random())),
      send: vi.fn(async () => undefined),
      interrupt: vi.fn(async () => undefined),
      terminate: vi.fn(async () => undefined),
      findStageTab: vi.fn(async () => undefined),
      callerStageRun: vi.fn(async () => null),
    };
    const active = createActiveStages();
    const outcome = await Promise.race([
      runAgentStage({
        homePath: home, stageRunId: "stg_cancelrace0001", stageId: "implement", roleId: "engineer", roleName: "Engineer",
        harness: "claude", model: null, mode: "full_auto", accessSource: "own_login",
        cwd: home, stageDir: home, relativeStageDir: ".matrix/factory/stg_cancelrace0001", token: "a".repeat(64),
        output: "commits" as never, budgets: { maxStageMinutes: 60, maxCostUsd: 5, maxTurns: 3, stallMinutes: 15 },
      }, {
        terminal, active, usage: null, emit: async () => undefined,
        // The coordinator's cancel closed the inbox row first: the running transition fails.
        onStarted: async () => false,
        monitorOptions: { pollMs: 5, sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }) },
        log: () => undefined,
      }),
      new Promise((resolve) => { setTimeout(() => resolve("still running"), 500); }),
    ]);
    expect(outcome).toEqual({ kind: "failed", code: "cancelled", retryable: false });
    expect(terminal.terminate).toHaveBeenCalledWith(REF);
    expect(active.current()).toBeNull();
  });
});
