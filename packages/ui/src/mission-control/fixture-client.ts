import type { AgentsMissionClient } from "@matrix-os/client";
import {
  HARD_DENY_KINDS, type AgentBlock, type AgentPage, type CapacityOverview, type FleetSnapshot, type GoalDetail, type GoalSummary, type Move,
  type PermissionRule, type ProgramSummary,
} from "@matrix-os/contracts/agents-mission";
import { fixtureCall, minutesAgo, type FixtureOptions } from "../studio-section/fixture.js";

type GoalSeed = [id: string, title: string, subtitle: string, state: GoalSummary["state"], layers: [number, number], prLine: string, ci: GoalSummary["ci"], findings: string | null, qa: GoalSummary["qa"], last: string, needsYou: number];

const GOALS: GoalSeed[] = [
  ["ws11", "WS-11 Team & org", "3 agents · A1–D4", "failed", [3, 7], "#4178 stack · 4/5 · CI ✗ · 1 merged", "fail", "1 P1", "fail", "CI failed 8m ago · e2e-team", 0],
  ["ws4", "WS-4 Agents orchestration", "5 agents · A1–A6 · Main computer", "needs_you", [4, 6], "#4135 stack · 4/5 · CI ✓ · 3 merged", "pass", "2 P2", "not_reported", "13m ago · Codex signed out", 1],
  ["ws9", "WS-9 Desktop, files, browser", "4 agents · Stack D · 2 computers", "stalled", [2, 5], "#4201 stack · 3/5 · CI ✓ · 2 merged", "pass", "1 P1 · 2 P2", "not_reported", "Stalled 42m · ws9-d2 no progress", 0],
  ["ws1", "WS-1 Terminals & herdr-core", "6 agents · Stacks A–C · 2 computers", "on_track", [7, 9], "#4120 stack · 5/5 · CI ✓ · 5 merged", "pass", null, "pass", "6m ago · ws1-c2 pushed", 0],
  ["ws5", "WS-5 Chat & memory", "3 agents · R1–R8", "on_track", [3, 5], "#4150 stack · 5/5 · CI running", "running", "1 P2", "not_reported", "2m ago · ws5-r8 committed", 0],
];

function goalSummary(seed: GoalSeed, now: () => Date): GoalSummary {
  const [id, title, subtitle, state, [done, planned], prLine, ci, findingsLine, qa, lastActivity, needsYouCount] = seed;
  return {
    id, title, subtitle, state, specPath: `specs/${id}/spec.md`, specChangedAt: minutesAgo(now, 90), layersDone: done, layersPlanned: planned,
    prLine, ci, findingsLine, qa, lastActivity, needsYouCount, agentCount: Number(subtitle[0]) || 1,
    stamp: { source: "github", observedAt: minutesAgo(now, 2), stale: false }, revision: 1,
  };
}

function program(goals: readonly GoalSummary[]): ProgramSummary {
  const count = (state: GoalSummary["state"]) => goals.filter((goal) => goal.state === state).length;
  return {
    id: "studio-v2", name: "Studio v2 launch", goalCount: goals.length, agentCount: goals.reduce((sum, goal) => sum + goal.agentCount, 0), computerCount: 3,
    counts: { on_track: count("on_track"), stalled: count("stalled"), needs_you: count("needs_you"), failed: count("failed"), done: count("done") },
    githubConnected: true,
  };
}

function agentPage(lineageId: string, now: () => Date): AgentPage {
  const base = (n: number) => ({ id: `b-${lineageId}-${n}`, position: `a${n}`, revision: 0, createdAt: minutesAgo(now, 20 - n) });
  const me = { lineageId, label: lineageId, harness: "codex" };
  const child = { lineageId: `${lineageId}-ux`, label: "ux-pass", harness: "claude" };
  const blocks: AgentBlock[] = [
    { ...base(1), kind: "message", author: "user", from: null, text: "Ship Stack D: routed browser and the files grid." },
    { ...base(2), kind: "tool_call", name: "bash", summary: "pnpm test tests/ui/ws9 — 48 passed", state: "done" },
    { ...base(3), kind: "child_agent", child, state: "finished_unread", summary: "Visual QA on Web Desktop and Electron" },
    { ...base(4), kind: "message", author: "envelope", from: child, text: "◆ From ux-pass (child) · finished · 2 layout fixes · Result: #4203" },
    { ...base(5), kind: "result", resultKind: "pr", title: "#4201 feat(files): grid view", body: "5/5 · CI ✓" },
    { ...base(6), kind: "approval", approvalId: "apr-ws9", title: "Run pnpm install --frozen-lockfile", state: "pending" },
    { ...base(7), kind: "embed", target: child, blockId: null, status: "stale", snapshot: "Layout fixes on Electron", lastSeenAt: minutesAgo(now, 12) },
    { ...base(8), kind: "marker", text: "Moved from Claude to Codex" },
  ];
  return { agent: me, breadcrumbs: [{ lineageId: "studio-v2", label: "Studio v2 launch", harness: null }, me], blocks, nextCursor: null, catchingUp: false };
}

/**
 * In-memory `AgentsMissionClient` for the skeleton (flag `agents_mission_control`). Revokes and moves are
 * revision-checked like the gateway's single writer.
 */
export function createMissionFixtureClient(options: FixtureOptions = {}): AgentsMissionClient {
  const now = options.now ?? (() => new Date());
  const empty = options.scenario === "empty";
  const goals = empty ? [] : GOALS.map((seed) => goalSummary(seed, now));
  let rules: PermissionRule[] = empty ? [] : [
    { id: "rule-tests", scope: "agent", scopeLabel: "ux-pass", commandKind: "run_tests", matchPrefix: ["pnpm", "test"], createdVia: "studio", useCount: 7, lastUsedAt: minutesAgo(now, 5), createdAt: minutesAgo(now, 600), revision: 0 },
    { id: "rule-lint", scope: "project", scopeLabel: "matrix-os", commandKind: "lint_format", matchPrefix: ["pnpm", "lint"], createdVia: "mobile_action", useCount: 2, lastUsedAt: null, createdAt: minutesAgo(now, 3000), revision: 0 },
  ];
  const moves = new Map<string, Move>();

  const fleet = (): FleetSnapshot => ({
    computers: empty ? [] : [
      { computerId: "computer:primary", name: "Main computer", state: "ok", cpuPct: 31, ramPct: 44, lastSeenAt: minutesAgo(now, 0) },
      { computerId: "computer:build-server", name: "build-server", state: "busy", cpuPct: 71, ramPct: 66, lastSeenAt: minutesAgo(now, 0) },
      { computerId: "computer:kiki-staging", name: "kiki-staging", state: "offline", cpuPct: null, ramPct: null, lastSeenAt: minutesAgo(now, 12) },
    ],
    accounts: empty ? [] : [
      { accountId: "acct-claude", harness: "claude", label: "Claude Max", level: "warn", fiveHourPct: 82, weeklyPct: 35, resetsAt: minutesAgo(now, -40), agentCount: 6, runOutEstimate: "runs out in about 40 min", observedAt: minutesAgo(now, 1), stale: false },
      { accountId: "acct-codex", harness: "codex", label: "Codex", level: "ok", fiveHourPct: 18, weeklyPct: 22, resetsAt: null, agentCount: 4, runOutEstimate: null, observedAt: minutesAgo(now, 1), stale: false },
    ],
    creditMinor: empty ? null : 4100,
    warning: !empty,
  });

  return {
    goals: {
      list: (_input, call) => fixtureCall(options, () => ({ programs: empty ? [] : [program(goals)], program: empty ? null : program(goals), goals, nextCursor: null }), call?.signal),
      get: ({ goalId }, call) => fixtureCall(options, (): GoalDetail => {
        const goal = goals.find((entry) => entry.id === goalId);
        if (!goal) throw new Error("not_found");
        return {
          goal,
          stall: goal.state === "stalled" ? { since: minutesAgo(now, 42), reason: "ws9-d2 no progress" } : null,
          layers: Array.from({ length: goal.layersPlanned }, (_, index) => ({
            ordinal: index + 1, title: `Layer ${index + 1}`, prNumber: index < goal.layersDone + 1 ? 4200 + index : null, branch: null,
            state: index < goal.layersDone ? "merged" : index === goal.layersDone ? "review" : "planned", reviewScore: index < goal.layersDone ? 5 : null,
            ci: index < goal.layersDone ? "pass" : "unknown",
          })),
          findings: goal.findingsLine ? [{ severity: "P1", title: "Dock overlaps the status bar on Electron", path: "desktop/src/renderer/src/features/desktop-shell/Dock.tsx", line: 88, prNumber: 4201 }] : [],
          qa: [{ surface: "web_desktop", result: goal.qa }, { surface: "electron", result: "not_reported" }, { surface: "web_canvas", result: "not_reported" }, { surface: "mobile", result: "not_reported" }],
          children: [{ nodeId: `${goal.id}-d2`, label: `${goal.id}-d2`, harness: "codex", state: goal.state === "stalled" ? "blocked" : "working", computerName: "Main computer" }],
        };
      }, call?.signal),
    },
    fleet: { get: (call) => fixtureCall(options, fleet, call?.signal) },
    moves: {
      options: (_input, call) => fixtureCall(options, () => [
        { target: { harness: "codex", accountId: "acct-codex" }, label: "Codex", computerName: "Main computer", usageLeftPct: 82, recommended: true, disabledReason: null },
        { target: { harness: "claude", accountId: "acct-claude" }, label: "Claude Max", computerName: "Main computer", usageLeftPct: 18, recommended: false, disabledReason: null },
        { target: { harness: "codex", accountId: "acct-codex-build" }, label: "Codex", computerName: "build-server", usageLeftPct: null, recommended: false, disabledReason: "Codex is signed out on build-server" },
      ], call?.signal),
      start: (input, call) => fixtureCall(options, () => input.nodeIds.map((nodeId, index) => {
        const move: Move = { id: `move-${moves.size + index + 1}`, nodeId, newNodeId: `${nodeId}-moved`, from: { harness: "claude", accountId: "acct-claude" }, to: input.to, initiator: "owner", state: "done", error: null, revision: 0, createdAt: now().toISOString(), finishedAt: now().toISOString() };
        moves.set(move.id, move);
        return move;
      }), call?.signal),
      get: ({ moveId }, call) => fixtureCall(options, () => {
        const move = moves.get(moveId);
        if (!move) throw new Error("not_found");
        return move;
      }, call?.signal),
      cancel: ({ moveId }, call) => fixtureCall(options, () => {
        const move = moves.get(moveId);
        if (!move) throw new Error("not_found");
        return move;
      }, call?.signal),
    },
    permissionRules: {
      list: (call) => fixtureCall(options, () => ({ rules, hardDeny: [...HARD_DENY_KINDS], audit: rules.map((rule) => ({ id: `ev-${rule.id}`, ruleId: rule.id, kind: "created" as const, commandKind: rule.commandKind, at: rule.createdAt })) }), call?.signal),
      revoke: ({ ruleId, baseRevision }, call) => fixtureCall(options, () => {
        const rule = rules.find((entry) => entry.id === ruleId);
        if (!rule) throw new Error("not_found");
        if (rule.revision !== baseRevision) throw new Error("conflict");
        rules = rules.filter((entry) => entry.id !== ruleId);
        return { rules, hardDeny: [...HARD_DENY_KINDS], audit: [] };
      }, call?.signal),
    },
    heavyQueue: {
      list: (_input, call) => fixtureCall(options, () => (empty ? [] : [{ id: "hq-1", computerId: "computer:build-server", kind: "race_test" as const, label: "ws9 race · pnpm test", position: 1, estimate: "~6 min", state: "queued" as const, queuedAt: minutesAgo(now, 3) }]), call?.signal),
      startAnyway: ({ id }, call) => fixtureCall(options, () => ({ id, computerId: "computer:build-server", kind: "race_test" as const, label: "ws9 race · pnpm test", position: 1, estimate: null, state: "started_anyway" as const, queuedAt: minutesAgo(now, 3) }), call?.signal),
    },
    pages: { get: ({ lineageId }, call) => fixtureCall(options, () => agentPage(lineageId, now), call?.signal) },
    refs: { search: ({ q }, call) => fixtureCall(options, () => (empty ? [] : [{ kind: "result" as const, lineageId: "ws9-ux", blockId: null, label: `ux-pass/result · ${q}`, archived: false }]), call?.signal) },
    backlinks: { list: ({ lineageId }, call) => fixtureCall(options, () => (empty ? [] : [{ from: { lineageId: "ws4", label: "ws4-a3", harness: "codex" }, blockId: "b-ws4-1", excerpt: `Mentioned @${lineageId}/result`, at: minutesAgo(now, 9) }]), call?.signal) },
    capacity: {
      get: (call) => fixtureCall(options, (): CapacityOverview => (empty ? { reclaim: [], jobComputers: [], pausedComputerIds: [] } : {
        reclaim: [{ id: "rc-1", computerId: "computer:build-server", computerName: "build-server", pressure: "warn", state: "proposed", items: [
          { id: "rc-1a", kind: "stale_build_cache", label: "Turbo cache · matrix-os", bytes: 2_400_000_000 },
          { id: "rc-1b", kind: "finished_worktree", label: "ws9-d1 worktree", bytes: 700_000_000 },
        ] }],
        jobComputers: [{ id: "job-1", goalId: "ws9", label: "job · ws9-race", state: "running", archiveExpiresAt: null }],
        pausedComputerIds: [],
      }), call?.signal),
    },
  };
}
