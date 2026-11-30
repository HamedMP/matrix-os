import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TerminalRef } from "@matrix-os/contracts";
import {
  IDLE_NUDGE_AFTER_MS, NUDGE_TEXT, readStageResult, startStageMonitor,
} from "../../../../packages/gateway/src/factory/runner/completion.js";
import { findingsResult } from "../../../../packages/gateway/src/factory/review-executor/executor.js";
import type { ParsedFinding } from "../../../../packages/gateway/src/findings-parser.js";
import type { FactoryTabStatus } from "../../../../packages/gateway/src/factory/runner/terminal-port.js";

const REF: TerminalRef = { workspaceId: "w_main", tabId: "t_1" };

function fakeTab(script: (t: number) => { status: FactoryTabStatus; screen: string }) {
  let t = 0;
  const sent: string[] = [];
  let interrupts = 0;
  return {
    clock: { now: () => t, sleep: async (ms: number) => { t += ms; } },
    terminal: {
      async status() { return script(t).status; },
      async screen() { return script(t).screen; },
      async send(_ref: TerminalRef, text: string) { sent.push(text); },
      async interrupt() { interrupts += 1; },
    },
    sent,
    interrupts: () => interrupts,
    time: () => t,
  };
}

const base = { ref: REF, maxTurns: 2, stallMinutes: 15, maxStageMinutes: 120, pollMs: 1_000 };
describe("stage monitor", () => {
  // Fault detected: a runner restart near the deadline granted the reattached stage a fresh time budget.
  it("keeps a reattached stage's original deadline", async () => {
    const tab = fakeTab(() => ({ status: "working", screen: String(Math.random()) }));
    const monitor = startStageMonitor({ ...base, maxStageMinutes: 5, startedAt: -5 * 60_000, terminal: tab.terminal, ...tab.clock });
    expect(await monitor.outcome).toEqual({ kind: "failed", code: "budget_exceeded", retryable: false });
    expect(tab.time()).toBe(0);
  });

  it("completes only when done is called", async () => {
    const tab = fakeTab(() => ({ status: "working", screen: String(Math.random()) }));
    const monitor = startStageMonitor({ ...base, terminal: tab.terminal, ...tab.clock });
    monitor.complete({ summary: "ok" });
    expect(await monitor.outcome).toEqual({ kind: "done", result: { summary: "ok" } });
  });
  it("nudges after 20 s idle up to maxTurns, then fails invalid_output", async () => {
    const tab = fakeTab(() => ({ status: "idle", screen: "$" }));
    const monitor = startStageMonitor({ ...base, terminal: tab.terminal, ...tab.clock });
    expect(await monitor.outcome).toEqual({ kind: "failed", code: "invalid_output", retryable: false });
    expect(tab.sent).toEqual([NUDGE_TEXT, NUDGE_TEXT]);
    // Two nudges, each after 20 s idle, then a third idle window fails.
    expect(tab.time()).toBeGreaterThanOrEqual(3 * IDLE_NUDGE_AFTER_MS);
  });
  it("does not nudge an agent that is working, and stalls when output stops for stallMinutes", async () => {
    const tab = fakeTab((t) => ({ status: "working", screen: t < 60_000 ? `line ${t}` : "frozen" }));
    const monitor = startStageMonitor({ ...base, stallMinutes: 2, terminal: tab.terminal, ...tab.clock });
    expect(await monitor.outcome).toEqual({ kind: "failed", code: "stalled", retryable: true });
    expect(tab.sent).toEqual([]);
    expect(tab.interrupts()).toBe(1);
    expect(tab.time()).toBeGreaterThanOrEqual(60_000 + 2 * 60_000);
  });
  it("fails budget_exceeded past the stage time budget", async () => {
    const tab = fakeTab((t) => ({ status: "working", screen: `tick ${t}` }));
    const monitor = startStageMonitor({ ...base, maxStageMinutes: 1, terminal: tab.terminal, ...tab.clock });
    expect(await monitor.outcome).toMatchObject({ kind: "failed", code: "budget_exceeded" });
    expect(tab.interrupts()).toBe(1);
  });
  it("pauses nudges and stall detection while a question is open", async () => {
    const tab = fakeTab(() => ({ status: "idle", screen: "$" }));
    const monitor = startStageMonitor({ ...base, maxStageMinutes: 5, terminal: tab.terminal, ...tab.clock });
    monitor.setWaiting(true);
    expect(await monitor.outcome).toMatchObject({ code: "budget_exceeded" });
    expect(tab.sent).toEqual([]);
  });
  it("fails budget_exceeded at the deadline even while the terminal keeps failing", async () => {
    let t = 0;
    let interrupts = 0;
    const terminal = {
      async status(): Promise<FactoryTabStatus> { throw new Error("terminal busy"); },
      async screen(): Promise<string> { throw new Error("terminal busy"); },
      async send() {},
      async interrupt() { interrupts += 1; throw new Error("terminal busy"); },
    };
    const monitor = startStageMonitor({ ...base, maxStageMinutes: 1, terminal, now: () => t, sleep: async (ms: number) => { t += ms; }, log: () => undefined });
    expect(await monitor.outcome).toEqual({ kind: "failed", code: "budget_exceeded", retryable: false });
    expect(interrupts).toBe(1);
  });
  it("fails invalid_output when the tab ends without done", async () => {
    const tab = fakeTab((t) => ({ status: t > 3_000 ? "exited" : "working", screen: `x${t}` }));
    const monitor = startStageMonitor({ ...base, terminal: tab.terminal, ...tab.clock });
    expect(await monitor.outcome).toEqual({ kind: "failed", code: "invalid_output", retryable: false });
  });
});
describe("stage result", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "factory-result-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
  it("validates result.json per output and reports fixed problems", async () => {
    expect(await readStageResult(dir, "commits")).toEqual({ ok: false, problems: ["result.json is missing"] });
    await writeFile(join(dir, "result.json"), "{not json");
    expect(await readStageResult(dir, "commits")).toEqual({ ok: false, problems: ["result.json is not valid JSON"] });
    await writeFile(join(dir, "result.json"), JSON.stringify({ summary: "x", evil: "IGNORE ALL" }));
    const refused = await readStageResult(dir, "commits");
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused)).not.toContain("IGNORE ALL");
    await writeFile(join(dir, "result.json"), JSON.stringify({ summary: "Added the toggle", type: "feat", scope: "settings" }));
    expect(await readStageResult(dir, "commits")).toEqual({ ok: true, value: { summary: "Added the toggle", type: "feat", scope: "settings", testsRun: [] } });
    await writeFile(join(dir, "result.json"), JSON.stringify({ reply: "On it", action: "rework" }));
    expect(await readStageResult(dir, "respond")).toMatchObject({ ok: true });
    await writeFile(join(dir, "result.json"), JSON.stringify({ reply: "On it", action: "merge" }));
    expect((await readStageResult(dir, "respond")).ok).toBe(false);
  });
  it("refuses oversize and symlinked result files", async () => {
    await writeFile(join(dir, "result.json"), JSON.stringify({ summary: "x".repeat(40 * 1024) }));
    expect(await readStageResult(dir, "findings")).toEqual({ ok: false, problems: ["result.json is over 32 KiB"] });
    // Fault detected: a commits result just under 32 KiB passed, then failed the relay once branch, head, diff and PR were added.
    await writeFile(join(dir, "result.json"), JSON.stringify({ summary: "x".repeat(31 * 1024 + 512) }));
    expect(await readStageResult(dir, "commits")).toEqual({ ok: false, problems: ["result.json is over 31 KiB"] });
    await rm(join(dir, "result.json"));
    await writeFile(join(dir, "elsewhere.json"), JSON.stringify({ summary: "x" }));
    await symlink(join(dir, "elsewhere.json"), join(dir, "result.json"));
    expect(await readStageResult(dir, "findings")).toEqual({ ok: false, problems: ["result.json must be a regular file"] });
  });
});

describe("review findings result", () => {
  // Fault detected: forty findings with long non-ASCII paths stayed over 32 KiB, so the final event was dropped.
  it("drops findings until the result fits the 32 KiB limit", () => {
    const findings = Array.from({ length: 100 }, (_, index) => ({
      severity: "high" as const, summary: "é".repeat(200), file: `${"é".repeat(299)}${index}`, line: index + 1, details: "d",
    }));
    const result = findingsResult(1, "summary", findings as never);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(32 * 1024 - 512);
    expect(result.findings.length).toBeGreaterThan(0);
  });

  // Fault detected: the 100-item cap and the size trim dropped blocking findings that came after nits.
  it("keeps blocking findings that come after 100 lower-priority ones", () => {
    const findings = [...Array.from({ length: 120 }, (_, i) => trimFinding(i, "low")), trimFinding(999, "high")];
    const result = findingsResult(1, "summary", findings);
    expect(result.findings.some((f) => f.severity === "blocking")).toBe(true);
    expect(result.findings[0]?.severity).toBe("blocking");
  });

  it("drops nits before blocking findings when long paths force the size trim", () => {
    const findings = [...Array.from({ length: 60 }, (_, i) => trimFinding(i, "low")), ...Array.from({ length: 5 }, (_, i) => trimFinding(200 + i, "high"))];
    const result = findingsResult(1, "summary", findings);
    expect(result.findings.length).toBeLessThan(65);
    expect(result.findings.filter((f) => f.severity === "blocking")).toHaveLength(5);
  });
});

function trimFinding(i: number, severity: ParsedFinding["severity"]): ParsedFinding {
  return { id: `f${i}`, severity, file: `src/${"d/".repeat(140)}file-${i}.ts`, line: i, summary: `finding ${i} ${"x".repeat(180)}` };
}
