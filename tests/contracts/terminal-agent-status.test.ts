import { describe, expect, it } from "vitest";
import {
  agentWireFactsFromHc,
  TerminalAgentWireFactsSchema,
  aggregateAgentStatus,
  childrenOf,
  identifyAgent,
  resolveTerminalAgentStatus,
  type TerminalAgentFacts,
} from "../../packages/contracts/src/terminal-agent-status.js";

const NOW = 1_794_769_100_000;
const resolve = (facts: TerminalAgentFacts) => resolveTerminalAgentStatus(facts, { nowMs: NOW });

// Recorded from hc 0.1.23 (`hc get t3 --json`): Claude Code reports 7501 itself.
const claudeForeground = {
  pid: 3_015_846,
  name: "claude",
  argv: ["/home/u/.local/bin/claude", "--resume", "bee4623f", "--permission-mode", "auto"],
  cwd: "/home/u/projects/matrix-retire-fast-ci",
};

describe("identifyAgent (Herdr's lookup table)", () => {
  it("maps names, 7501 apps and paths to canonical agent ids", () => {
    expect(identifyAgent("claude-code")).toBe("claude");
    expect(identifyAgent("/usr/local/bin/codex")).toBe("codex");
    expect(identifyAgent("opencode2")).toBe("opencode");
    expect(identifyAgent("agy")).toBe("antigravity");
    expect(identifyAgent("cursor-agent")).toBe("cursor");
    expect(identifyAgent("muse-bin-0.1.0-R708.1")).toBe("muse");
    expect(identifyAgent("muse-binary")).toBeNull();
    expect(identifyAgent("bash")).toBeNull();
  });
});

describe("resolveTerminalAgentStatus precedence (spec 2772 S2)", () => {
  it("a 7501 done report on an unseen turn is done, and idle once the turn is seen", () => {
    const facts: TerminalAgentFacts = {
      report: { state: "done", app: "claude-code", atMs: NOW - 12_000 },
      foreground: claudeForeground, turn: 33, seenTurn: 32, observedAtMs: NOW - 500,
    };
    const unseen = resolve(facts);
    expect(unseen).toMatchObject({ agent: "claude", status: "done", source: "osc7501", stale: false });
    expect(unseen.program).toEqual({ name: "claude", pid: 3_015_846 });
    expect(unseen.cwd).toBe("/home/u/projects/matrix-retire-fast-ci");
    expect(unseen.explain[0]).toBe("7501 from claude-code: done, 12 s ago");
    expect(unseen.explain).toContain("turn 33 not seen yet → done");

    const seen = resolve({ ...facts, seenTurn: 33 });
    expect(seen.status).toBe("idle");
    expect(seen.explain).toContain("turn 33 seen → idle");
  });

  it("blocked becomes needs-you with its kind, error becomes failed", () => {
    const blocked = resolve({ report: { state: "blocked", kind: "permission", app: "codex", msg: "Apply patch?", atMs: NOW }, observedAtMs: NOW });
    expect(blocked).toMatchObject({ agent: "codex", status: "needs-you", kind: "permission", activity: "Apply patch?" });
    const errored = resolve({ report: { state: "error", app: "pi", atMs: NOW }, observedAtMs: NOW });
    expect(errored.status).toBe("failed");
    expect(errored.kind).toBeUndefined();
  });

  it("an exit wins: code 0 is done, anything else failed", () => {
    expect(resolve({ finished: true, exitCode: 0, report: { state: "working", atMs: NOW } }).status).toBe("done");
    const failed = resolve({ finished: true, exitCode: 1 });
    expect(failed).toMatchObject({ status: "failed", source: "exit", program: null });
    expect(failed.explain[0]).toBe("exited with code 1 → failed");
    expect(resolve({ finished: true, exitCode: 0, finishedSeen: true }).status).toBe("idle");
  });

  it("the program's 7501 report wins over integrations and the screen", () => {
    const result = resolve({
      report: { state: "working", app: "claude-code", atMs: NOW },
      integration: { source: "matrix:claude", agent: "claude", state: "idle", atMs: NOW, fullLifecycle: false },
      screen: { agent: "claude", state: "blocked", ruleId: "bash_permission_prompt", priority: 850, visibleBlocker: true },
    });
    expect(result.status).toBe("working");
    expect(result.explain).toContain("screen rule claude/bash_permission_prompt skipped: program reports");
  });

  it("a full-lifecycle integration wins over the screen while its agent is in front", () => {
    const result = resolve({
      integration: { source: "matrix:pi", agent: "pi", state: "working", atMs: NOW - 2_000, fullLifecycle: true },
      screen: { agent: "pi", state: "blocked", ruleId: "weak_blocker", priority: 600, visibleBlocker: true },
      foreground: { name: "pi" },
    });
    expect(result).toMatchObject({ agent: "pi", status: "working", source: "integration" });
  });

  it("a visible screen blocker overrides a partial integration that is not blocked", () => {
    const result = resolve({
      integration: { source: "matrix:codex", agent: "codex", state: "working", atMs: NOW, fullLifecycle: false },
      screen: { agent: "codex", state: "blocked", ruleId: "live_strong_blocker", priority: 900, visibleBlocker: true },
      foreground: { name: "codex" },
    });
    expect(result).toMatchObject({ status: "needs-you", source: "screen" });
    expect(result.explain).toContain("screen rule codex/live_strong_blocker (900): blocked");
  });

  it("a full-lifecycle integration stops counting once another program is in front", () => {
    const result = resolve({
      integration: { source: "matrix:pi", agent: "pi", state: "working", atMs: NOW, fullLifecycle: true },
      foreground: { name: "vim" },
    });
    expect(result).toMatchObject({ agent: null, status: "idle", source: "process", program: { name: "vim", pid: null } });
  });

  it("the foreground process alone names the agent, idle", () => {
    const result = resolve({ foreground: { name: "node", argv: ["node", "/usr/lib/node_modules/@openai/codex/bin/codex.js"] } });
    expect(result).toMatchObject({ agent: "codex", status: "idle", source: "process" });
  });

  it("a plain shell has no agent and no program, so ⌘W never asks", () => {
    const result = resolve({ foreground: { name: "zsh", cwd: "/home/u" }, cwd: "/home/u" });
    expect(result).toMatchObject({ agent: null, program: null, status: "idle", source: "none", cwd: "/home/u" });
  });

  it("never invents a report time and marks facts older than 10 s stale", () => {
    const result = resolve({ report: { state: "working", app: "claude-code", atMs: null }, observedAtMs: NOW - 10_001 });
    expect(result.reportedAt).toBeNull();
    expect(result.stale).toBe(true);
    expect(result.explain[0]).toBe("7501 from claude-code: working, time unknown");
    expect(resolve({ report: { state: "working", atMs: null } }).stale).toBe(false);
  });

  it("lists in-pane sub-agent records with their own status, capped", () => {
    const records = Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`a/${index}`, { state: index === 0 ? "blocked" : "working", app: "claude-code", title: `Task ${index}`, atMs: NOW }]));
    const result = resolve({ report: { state: "working", app: "claude-code", atMs: NOW }, records });
    expect(result.records).toHaveLength(64);
    expect(result.records[0]).toEqual({ id: "a/0", agent: "claude", status: "needs-you", title: "Task 0" });
  });

  it("bounds and sanitizes text from programs", () => {
    const result = resolve({ report: { state: "blocked", app: "x\u001b]0;evil", msg: `ok\u0007${"y".repeat(400)}`, atMs: NOW } });
    expect(result.activity).not.toMatch(/[\u0000-\u001f]/);
    expect(result.activity!.length).toBeLessThanOrEqual(200);
    for (const line of result.explain) {
      expect(line).not.toMatch(/[\u0000-\u001f]/);
      expect(line.length).toBeLessThanOrEqual(160);
    }
  });
});

describe("account limit (launch: observation only, shown as Needs you)", () => {
  const limit = {
    agent: "claude" as const, window: "week" as const, resetsAt: "2026-12-15T01:00:00.000Z",
    line: "You've hit your weekly limit · resets Dec 15, 2am (Europe/Berlin)",
    episodeId: "0f8c2f6e-3b1a-4c55-9d2e-1a2b3c4d5e6f", observedAtMs: NOW - 2_000,
  };

  it("a stopped agent at a limit screen needs you, with the reset time, over its idle report", () => {
    const status = resolve({
      report: { state: "idle", app: "claude-code", atMs: NOW - 5_000 },
      foreground: claudeForeground, limit, observedAtMs: NOW,
    });
    expect(status).toMatchObject({
      agent: "claude", status: "needs-you", kind: "limit", source: "screen",
      limit: { window: "week", resetsAt: "2026-12-15T01:00:00.000Z" },
      activity: "You've hit your weekly limit · resets Dec 15, 2am (Europe/Berlin)",
    });
    expect(status.explain.join("\n")).toMatch(/limit screen: week, resets 2026-12-15T01:00:00.000Z → needs-you \(observation\)/);
  });

  it("an agent working again is no longer at the limit; an exit still wins", () => {
    expect(resolve({ report: { state: "working", app: "claude-code", atMs: NOW }, foreground: claudeForeground, limit, observedAtMs: NOW }))
      .toMatchObject({ status: "working", source: "osc7501" });
    expect(resolve({ finished: true, exitCode: 1, limit, observedAtMs: NOW })).toMatchObject({ status: "failed", source: "exit" });
  });

  it("wire facts carry the limit and reject junk", () => {
    expect(TerminalAgentWireFactsSchema.safeParse({ observedAtMs: NOW, limit }).success).toBe(true);
    expect(TerminalAgentWireFactsSchema.safeParse({ observedAtMs: NOW, limit: { ...limit, episodeId: "x" } }).success).toBe(false);
    expect(TerminalAgentWireFactsSchema.safeParse({ observedAtMs: NOW, limit: { ...limit, line: "x".repeat(401) } }).success).toBe(false);
  });
});

describe("wire facts (gateway → every surface)", () => {
  it("builds bounded wire facts from an hc terminal without argv, and resolves them the same way", () => {
    const wire = agentWireFactsFromHc({
      status: { state: "blocked", kind: "question", app: "claude-code", msg: "Which branch?" },
      status_ms: NOW - 1_000,
      records: { "a/b": { state: "working", app: "claude-code", title: "Run tests" } },
      foreground: { pid: 7, name: "node", argv: ["node", "/x/node_modules/@openai/codex/bin/codex.js", "--secret-token=abc"], cwd: "/home/u/app" },
      turn: 4, labels: { "herdr.seen": "3" }, cwd: "/home/u",
    }, { observedAtMs: NOW });
    expect(JSON.stringify(wire)).not.toContain("secret");
    expect(wire.foreground).toEqual({ pid: 7, name: "node", cwd: "/home/u/app", agent: "codex" });
    expect(TerminalAgentWireFactsSchema.parse(wire)).toEqual(wire);
    const resolved = resolve(wire);
    expect(resolved).toMatchObject({ agent: "claude", status: "needs-you", kind: "question", activity: "Which branch?" });
    expect(resolved.records).toEqual([{ id: "a/b", agent: "claude", status: "working", title: "Run tests" }]);
  });

  it("keeps a missing core time unknown and tolerates junk", () => {
    const wire = agentWireFactsFromHc({ status: { state: "working" }, status_ms: null, foreground: "junk", records: 5, turn: -1 }, { observedAtMs: NOW });
    expect(wire.report).toEqual({ state: "working", atMs: null });
    expect(wire.foreground).toBeNull();
    expect(wire.records).toBeUndefined();
    expect(wire.turn).toBeNull();
  });

  it("rejects oversized wire facts", () => {
    const records = Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`r${index}`, { state: "working", atMs: null }]));
    expect(TerminalAgentWireFactsSchema.safeParse({ records, observedAtMs: NOW }).success).toBe(false);
  });
});

describe("tree and aggregate (spec 2772 S3)", () => {
  it("takes the most urgent status: needs-you > failed > done > working > idle", () => {
    expect(aggregateAgentStatus(["idle", "working", "done"])).toBe("done");
    expect(aggregateAgentStatus(["working", "failed", "done"])).toBe("failed");
    expect(aggregateAgentStatus(["failed", "needs-you"])).toBe("needs-you");
    expect(aggregateAgentStatus([])).toBe("idle");
  });

  it("finds the children a terminal started", () => {
    const list = [
      { id: "t1", parent: null }, { id: "t2", parent: "t1" }, { id: "t3", parent: "t1" }, { id: "t4", parent: "t2" },
    ];
    expect(childrenOf("t1", list).map((child) => child.id)).toEqual(["t2", "t3"]);
    expect(childrenOf("t4", list)).toEqual([]);
  });
});
