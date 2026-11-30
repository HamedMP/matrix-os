import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TerminalRef } from "@matrix-os/contracts";
import type { UsageEvent } from "@matrix-os/contracts/ai-usage";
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

describe("agent stage final usage", () => {
  // Fault detected: usage indexed after the stage settled was never sampled, so an over-budget stage still pushed and opened a PR.
  it("refreshes usage before the final sample and fails a stage that is over budget there", async () => {
    home = await mkdtemp(join(tmpdir(), "factory-final-usage-"));
    let indexed = false; const events: unknown[] = [];
    const event = (to: Date) => ({ id: "e1", session: "s1", agent: "claude", model: "claude-opus-5", timestamp: new Date(to.getTime() - 10).toISOString(), input: 150_000, cachedInput: 0, cacheWrite: 0, cacheWrite5m: 0, output: 50_000 }) as UsageEvent;
    const active = createActiveStages();
    const terminal = { start: async () => ({ ref: REF, firstMessageSent: true }), status: async () => "working" as const, screen: async () => String(Math.random()),
      send: async () => undefined, interrupt: async () => undefined, terminate: async () => undefined, findStageTab: async () => undefined, callerStageRun: async () => null };
    const run = runAgentStage({
      homePath: home, stageRunId: "stg_finalusage0001", stageId: "implement", roleId: "engineer", roleName: "Engineer",
      harness: "claude", model: null, mode: "local", accessSource: "own_login", cwd: home, stageDir: join(home, "s"), relativeStageDir: "s",
      token: "a".repeat(64), output: "commits", budgets: { maxStageMinutes: 60, maxCostUsd: 1, maxTurns: 3, stallMinutes: 30 }, reattach: REF, startedAt: new Date(Date.now() - 1000),
    }, {
      terminal, active, emit: async (e) => { events.push(e); }, onStarted: async () => true,
      usage: { between: async (_from, to) => (indexed ? [event(to)] : []), refresh: async () => { indexed = true; } },
      monitorOptions: { pollMs: 5, sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }) },
    });
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    active.current()!.monitor.complete({ summary: "ok", testsRun: [] });
    expect(await run).toEqual({ kind: "failed", code: "budget_exceeded", retryable: false });
    expect(events).toContainEqual(expect.objectContaining({ kind: "usage", inputTokens: 150_000 }));
  });
});
