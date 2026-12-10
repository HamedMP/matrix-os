import {
  HARD_DENY_KINDS, type CapacityOverview, type FleetSnapshot, type GoalDetail, type GoalSummary, type HeavyQueueItem, type JobComputerQuote,
  type MissionActivity, type Move, type MoveOptionsResponse, type PermissionRule, type ProgramSummary,
} from "@matrix-os/contracts/agents-mission";
import { minutesAgo } from "../studio-section/fixture.js";

/**
 * Fixture rows for mission control, copied from the Figma frames of section 85 so the fixture renders the
 * same screens: 85.1 Board, 85.2 goal drawer, 85.5 Fleet, 85.6/85.7 Move, 85.8 Activity, 85.9 rules,
 * 85.10 heavy queue, 85.19-85.22 capacity.
 */
export type MissionStory = "board" | "first-goal" | "saturated" | "placement" | "pressure" | "archive" | "stale";
type Clock = () => Date;

type GoalSeed = [id: string, title: string, subtitle: string, state: GoalSummary["state"], layers: [number, number], prLine: string | null, ci: GoalSummary["ci"], findings: string | null, qa: GoalSummary["qa"], last: string, needsYou: number, ageMin: number];

const VISIBLE: GoalSeed[] = [
  ["ws1", "WS-1 Terminals & herdr-core", "6 agents · Stacks A–C · 2 computers", "on_track", [7, 9], "#4120 stack · 5/5 · CI ✓ · 5 merged", "pass", null, "pass", "6m ago · ws1-c2 pushed", 0, 6],
  ["ws4", "WS-4 Agents orchestration", "5 agents · A1–A6 · Main computer", "needs_you", [4, 6], "#4135 stack · 4/5 · CI ✓ · 3 merged", "pass", "2 P2", "not_reported", "13m ago · Codex signed out", 1, 13],
  ["ws5", "WS-5 Chat & memory", "3 agents · R1–R8", "on_track", [3, 5], "#4150 stack · 5/5 · CI running", "running", "1 P2", "not_reported", "2m ago · ws5-r8 committed", 0, 2],
  ["ws6", "WS-6 Rabbits", "4 agents · A1–B6", "on_track", [5, 8], "#4161 stack · 5/5 · CI ✓ · 4 merged", "pass", null, "not_reported", "9m ago · ws6-b2 opened #4168", 0, 9],
  ["ws9", "WS-9 Desktop, files, browser", "4 agents · Stack D · 2 computers", "stalled", [2, 5], "#4201 stack · 3/5 · CI ✓ · 2 merged", "pass", "1 P1 · 2 P2", "not_reported", "Stalled 42m · ws9-d2 no progress", 0, 42],
  ["ws11", "WS-11 Team & org", "3 agents · A1–D4", "failed", [3, 7], "#4178 stack · 4/5 · CI ✗ · 1 merged", "fail", "1 P1", "fail", "CI failed 8m ago · e2e-team", 0, 8],
  ["ws14", "WS-14 Voice & overlay", "2 agents · B1–B4", "on_track", [2, 4], "#4189 stack · 5/5 · CI ✓", "pass", null, "not_reported", "21m ago · ws14-b2 ready", 0, 21],
  ["ws15", "WS-15 Lifecycle & billing", "3 agents · C1–F1", "needs_you", [4, 7], "#4140 stack · 5/5 · CI ✓ · 2 merged", "pass", "1 P2", "not_reported", "Out of usage · Claude Max", 1, 30],
];

/** The other nine goals behind "+9 goals · 4 done". */
const MORE: GoalSeed[] = [
  ["ws2", "WS-2 Public API & CLI", "2 agents · A1–A4", "done", [4, 4], "#4101 stack · 5/5 · CI ✓ · 4 merged", "pass", null, "pass", "1h ago · merged", 0, 60],
  ["ws3", "WS-3 Shell & rail", "3 agents · S0–S6", "done", [6, 6], "#4110 stack · 5/5 · CI ✓ · 6 merged", "pass", null, "pass", "2h ago · merged", 0, 120],
  ["ws7", "WS-7 Settings", "1 agent · A1–A3", "done", [3, 3], "#4122 stack · 5/5 · CI ✓ · 3 merged", "pass", null, "pass", "3h ago · merged", 0, 180],
  ["ws8", "WS-8 Files", "1 agent · A1–A2", "done", [2, 2], "#4126 stack · 5/5 · CI ✓ · 2 merged", "pass", null, "pass", "4h ago · merged", 0, 240],
  ["ws10", "WS-10 Brain", "2 agents · B1–B5", "on_track", [2, 5], "#4171 stack · 5/5 · CI ✓", "pass", null, "not_reported", "14m ago · ws10-b3 pushed", 0, 14],
  ["ws12", "WS-12 Messaging", "2 agents · M1–M4", "on_track", [1, 4], "#4180 stack · 4/5 · CI ✓", "pass", "1 P2", "not_reported", "18m ago · ws12-m2 pushed", 0, 18],
  ["ws13", "WS-13 Usage", "1 agent · U1–U3", "on_track", [1, 3], "#4183 stack · 5/5 · CI running", "running", null, "not_reported", "5m ago · ws13-u2 committed", 0, 5],
  ["ws16", "WS-16 Mail & calendar", "2 agents · E1–E5", "stalled", [1, 5], "#4192 stack · 3/5 · CI ✓", "pass", "1 P2", "not_reported", "Stalled 25m · ws16-e2 no progress", 0, 25],
  ["ws17", "WS-17 Mobile", "3 agents · M1–M19", "needs_you", [5, 9], "#4195 stack · 4/5 · CI ✓ · 3 merged", "pass", "2 P2", "not_reported", "7m ago · Xcode sign-in", 1, 7],
];

function goalSummary(seed: GoalSeed, now: Clock, story: MissionStory): GoalSummary {
  const [id, title, subtitle, state, [done, planned], prLine, ci, findingsLine, qa, lastActivity, needsYouCount, ageMin] = seed;
  const stale = story === "stale";
  return {
    id, title, subtitle, state, specPath: `specs/${id}/spec.md`, specState: id === "ws11" ? "changed" : "ok", specChangedAt: minutesAgo(now, 120),
    // MC-1.6: a stale CI result is never shown as passing.
    layersDone: done, layersPlanned: planned, prLine: stale && prLine ? prLine.replace("CI ✓", "CI —") : prLine, ci: stale && ci === "pass" ? "unknown" : ci, findingsLine, qa, lastActivity, needsYouCount,
    agentCount: Number.parseInt(subtitle, 10) || 1,
    stamp: { source: "github", observedAt: minutesAgo(now, stale ? 34 : Math.min(ageMin, 2)), stale }, revision: 1,
  };
}

export function fixtureGoals(now: Clock, story: MissionStory): GoalSummary[] {
  return [...VISIBLE, ...MORE].map((seed) => goalSummary(seed, now, story));
}

export function fixtureProgram(goals: readonly GoalSummary[], story: MissionStory): ProgramSummary {
  const count = (state: GoalSummary["state"]) => goals.filter((goal) => goal.state === state).length;
  return {
    id: "studio-v2", name: "Studio v2 launch", goalCount: goals.length, agentCount: 41, computerCount: 3,
    counts: { on_track: count("on_track"), stalled: count("stalled"), needs_you: count("needs_you"), failed: count("failed"), done: count("done") },
    githubConnected: story !== "stale",
  };
}

export function fixtureGoalDetail(goal: GoalSummary, now: Clock, story: MissionStory): GoalDetail {
  const ws9 = goal.id === "ws9";
  const layers: GoalDetail["layers"] = ws9 ? [
    { ordinal: 1, title: "C4 agent tabs, Observe / Take control", prNumber: 4188, branch: "hamed/ws9-c4", state: "merged", reviewScore: 5, ci: "pass" },
    { ordinal: 2, title: "D1 window leases + risk classifier", prNumber: 4201, branch: "hamed/ws9-d1", state: "merged", reviewScore: 5, ci: "pass" },
    { ordinal: 3, title: "D2a runs, view relay", prNumber: 4207, branch: "hamed/ws9-d2a", state: "review", reviewScore: 5, ci: "pass" },
    { ordinal: 4, title: "D2b run components", prNumber: 4212, branch: "hamed/ws9-d2b", state: "in_progress", reviewScore: 3, ci: "unknown" },
    { ordinal: 5, title: "D3 Agent access + pre-approvals", prNumber: null, branch: null, state: "planned", reviewScore: null, ci: "unknown" },
  ] : Array.from({ length: goal.layersPlanned }, (_, index) => ({
    ordinal: index + 1, title: `Layer ${index + 1}`, prNumber: index <= goal.layersDone ? 4200 + index : null, branch: null,
    state: index < goal.layersDone ? "merged" as const : index === goal.layersDone ? "review" as const : "planned" as const,
    reviewScore: index < goal.layersDone ? 5 : null, ci: index < goal.layersDone ? "pass" as const : "unknown" as const,
  }));
  return {
    goal,
    context: ws9 ? "Studio v2 launch · 4 agents · build-server, Main computer" : `Studio v2 launch · ${goal.subtitle}`,
    stall: goal.state === "stalled" ? { since: minutesAgo(now, 42), reason: ws9 ? "ws9-d2-runs" : `${goal.id}-agent`, detail: "Idle since 13:58 · Claude Max 96%.", moveToLabel: "Codex" } : null,
    // MC-1.6: stale GitHub data never shows a layer as passing either.
    layers: goal.stamp.stale ? layers.map((layer) => (layer.ci === "pass" ? { ...layer, ci: "unknown" as const } : layer)) : layers,
    findings: ws9 ? [
      { severity: "P1", title: "View socket has no idle timeout", path: "packages/gateway/src/browser-relay.ts", line: 88, prNumber: 4212 },
      { severity: "P2", title: "Thumbnail cache has no size cap", path: "packages/ui/src/thumbnails.ts", line: 41, prNumber: 4212 },
      { severity: "P2", title: "Missing bodyLimit on /browser/runs/:id/stop", path: null, line: null, prNumber: 4207 },
    ] : [],
    qa: ws9
      ? [{ surface: "web_desktop", result: "pass" }, { surface: "electron", result: "pass" }, { surface: "web_canvas", result: "not_reported" }, { surface: "mobile", result: "not_reported" }]
      : [{ surface: "web_desktop", result: goal.qa }, { surface: "electron", result: "not_reported" }, { surface: "web_canvas", result: "not_reported" }, { surface: "mobile", result: "not_reported" }],
    children: [{
      nodeId: ws9 ? "ws9-d2-runs" : `${goal.id}-agent`, label: ws9 ? "ws9-d2-runs" : `${goal.id}-agent`, harness: "claude",
      state: goal.state === "stalled" ? "blocked" : "working", computerName: "Main computer", placement: "own worktree", lastLine: goal.state === "stalled" ? "no output for 42m" : null,
    }],
    sources: { layers: goal.stamp, findings: "Greptile + human review", qa: ws9 ? { label: "visual-qa pane", at: minutesAgo(now, 60) } : null, agentsAt: minutesAgo(now, 4) },
    archive: story === "archive" && ws9 ? {
      jobComputerId: "job-7", jobLabel: "job-7", destroyedAt: minutesAgo(now, 30), costMinor: 27, budgetMinor: 200, outcome: "Merged #4230 · verified archive saved.", verified: true,
      keptUntil: "2027-03-08T00:00:00.000Z", resumeComputer: { computerId: "computer:primary", name: "Main computer" },
      items: [
        { kind: "bundle", label: "7f3a1c.bundle · 3 branches", size: "12 MB" },
        { kind: "logs", label: "Logs · 3 agents", size: "4.1 MB" },
        { kind: "tests", label: "Test results · vitest + JUnit", size: "220 KB" },
        { kind: "screenshots", label: "Screenshots · Web Desktop, Electron", size: "3.8 MB" },
        { kind: "lessons", label: "2 lessons · ~/agents/lessons", size: "kept" },
        { kind: "pages", label: "3 agent pages", size: "in Postgres" },
      ],
    } : null,
  };
}

export function fixtureFleet(now: Clock, story: MissionStory): FleetSnapshot {
  const hot = story === "saturated" || story === "placement";
  return {
    computers: [
      { computerId: "computer:primary", name: "Main computer", state: "ok", cpuPct: 31, ramPct: 44, lastSeenAt: minutesAgo(now, 0), queuedCount: 0, saturatedSince: null },
      hot
        ? { computerId: "computer:build-server", name: "build-server", state: "saturated", cpuPct: 98, ramPct: 94, lastSeenAt: minutesAgo(now, 0), queuedCount: 3, saturatedSince: minutesAgo(now, 4) }
        : { computerId: "computer:build-server", name: "build-server", state: "busy", cpuPct: 71, ramPct: 66, lastSeenAt: minutesAgo(now, 0), queuedCount: 0, saturatedSince: null },
      { computerId: "computer:kiki-staging", name: "kiki-staging", state: "offline", cpuPct: null, ramPct: null, lastSeenAt: minutesAgo(now, 12), queuedCount: 0, saturatedSince: null },
    ],
    accountsSource: "ok",
    accounts: [
      { accountId: "acct-claude-max", harness: "claude", label: "Claude · Max · personal", level: hot ? "critical" : "ok", fiveHourPct: hot ? 92 : 35, weeklyPct: 71, resetsAt: minutesAgo(now, -48), weeklyResetsAt: "2026-12-10T09:00:00.000Z", agentCount: 3, runOutEstimate: "runs out in about 40 min", observedAt: minutesAgo(now, 1), stale: false },
      { accountId: "acct-claude-team", harness: "claude", label: "Claude · Team seat", level: "ok", fiveHourPct: 22, weeklyPct: 30, resetsAt: minutesAgo(now, -180), weeklyResetsAt: "2026-12-14T09:00:00.000Z", agentCount: 1, runOutEstimate: null, observedAt: minutesAgo(now, 1), stale: false },
      { accountId: "acct-codex", harness: "codex", label: "Codex · Pro", level: "ok", fiveHourPct: 18, weeklyPct: 25, resetsAt: minutesAgo(now, -240), weeklyResetsAt: "2026-12-11T09:00:00.000Z", agentCount: 2, runOutEstimate: null, observedAt: minutesAgo(now, 1), stale: false },
      { accountId: "acct-gemini", harness: "antigravity", label: "Gemini · Antigravity", level: hot ? "critical" : "ok", fiveHourPct: hot ? 96 : 40, weeklyPct: null, resetsAt: "2026-12-10T00:00:00.000Z", weeklyResetsAt: null, agentCount: 1, runOutEstimate: null, observedAt: minutesAgo(now, 1), stale: false },
    ],
    creditMinor: 420,
    creditLimitMinor: 1000,
    agents: [
      { lineageId: "ux-pass", label: "ux-pass", harness: "claude", accountId: "acct-claude-max", accountLabel: "Max · personal", sharePct: 61, amount: "1.2M tokens" },
      { lineageId: "ws9-d2-runs", label: "ws9-d2-runs", harness: "claude", accountId: "acct-claude-max", accountLabel: "Max · personal", sharePct: 24, amount: "480k" },
      { lineageId: "ws4-agents", label: "ws4-agents", harness: "codex", accountId: "acct-codex", accountLabel: "Pro", sharePct: 12, amount: "210k" },
      { lineageId: "ws9-d2b-ui", label: "ws9-d2b-ui", harness: "antigravity", accountId: "acct-gemini", accountLabel: "Gemini", sharePct: 40, amount: "of today" },
      { lineageId: "ws5-r8", label: "ws5-r8", harness: "claude", accountId: "acct-claude-team", accountLabel: "Team seat", sharePct: 22, amount: "300k" },
    ],
    limits: hot ? [{ accountId: "acct-claude-max", title: "Claude Max runs out in ~40m", policy: "ask", nodeIds: ["ux-pass", "ws9-d2-runs", "fix-ci"] }] : [],
    warning: hot,
    observedAt: minutesAgo(now, 1),
  };
}

export function fixtureMoveOptions(nodeId: string): MoveOptionsResponse {
  return {
    agentLabel: nodeId,
    current: { harness: "claude", label: "Claude · Max · personal", level: "critical", detail: "96% used · resets 48m · paused" },
    options: [
      { target: { harness: "codex", accountId: "acct-codex" }, label: "Codex · Pro", computerName: "Main computer", usageLeftPct: 82, recommended: true, detail: "18% used · same class", disabledReason: null },
      { target: { harness: "antigravity", accountId: "acct-gemini" }, label: "Antigravity · Gemini", computerName: "Main computer", usageLeftPct: 4, recommended: false, detail: "96% of today used", disabledReason: "96% of today used" },
      { target: { harness: "opencode", accountId: "acct-matrix-ai" }, label: "OpenCode · Matrix AI credit", computerName: "Main computer", usageLeftPct: null, recommended: false, detail: "$4.20 left · DeepSeek V4.1 Flash", disabledReason: null },
      { target: { harness: "claude", accountId: "acct-claude-team" }, label: "Claude · Team seat", computerName: "Main computer", usageLeftPct: 78, recommended: false, detail: "22% used · other account", disabledReason: null },
    ],
    carries: [
      { kind: "worktree", text: `Worktree ${nodeId.replace(/-runs$/, "")} · branch + uncommitted` },
      { kind: "brief", text: "Brief, status/ws9.md, labels" },
      { kind: "handoff", text: "Handoff summary (auto-generated)" },
      { kind: "children", text: "2 children · tree position" },
      { kind: "rules", text: "Rules keep · open approvals re-asked" },
    ],
  };
}

export function fixtureMoves(now: Clock): Move[] {
  const base = { initiator: "owner" as const, error: null, revision: 2, finishedAt: null };
  return [
    { ...base, id: "move-1", nodeId: "ws9-d2-runs", newNodeId: null, from: { harness: "claude", accountId: "acct-claude-max" }, to: { harness: "codex", accountId: "acct-codex" }, agentLabel: "ws9-d2-runs", fromLabel: "Claude", toLabel: "Codex · Pro", toComputerName: "Main computer", summaryBytes: 1_843, approvalsReset: 1, state: "starting", createdAt: new Date(now().getTime() - 41_000).toISOString() },
    { ...base, id: "move-2", nodeId: "ws9-docs", newNodeId: null, from: { harness: "claude", accountId: "acct-claude-max" }, to: { harness: "codex", accountId: "acct-codex-build" }, agentLabel: "ws9-docs", fromLabel: "Claude", toLabel: "Codex", toComputerName: "build-server", summaryBytes: null, approvalsReset: 0, state: "failed", error: "Codex signed out on build-server. Nothing moved.", createdAt: minutesAgo(now, 2), finishedAt: minutesAgo(now, 2) },
    { ...base, id: "move-3", nodeId: "ux-pass", newNodeId: "ux-pass-2", initiator: "pool_policy", from: { harness: "claude", accountId: "acct-claude-max" }, to: { harness: "codex", accountId: "acct-codex" }, agentLabel: "ux-pass", fromLabel: "Claude", toLabel: "Codex · Pro", toComputerName: "Main computer", summaryBytes: 2_100, approvalsReset: 0, state: "done", createdAt: minutesAgo(now, 1), finishedAt: minutesAgo(now, 1) },
  ];
}

export function fixtureHeavyQueue(now: Clock): HeavyQueueItem[] {
  return [
    { id: "hq-1", computerId: "computer:build-server", kind: "race_test", label: "Race · 3 test runs", detail: "ws1-race · vitest in 3 worktrees", runOnComputerName: null, position: 1, estimate: "2 min", state: "queued", queuedAt: minutesAgo(now, 3) },
    { id: "hq-2", computerId: "computer:build-server", kind: "test_command", label: "pnpm build:shell:production", detail: "ws15-billing · production shell build", runOnComputerName: null, position: 2, estimate: "6 min", state: "queued", queuedAt: minutesAgo(now, 2) },
    { id: "hq-3", computerId: "computer:build-server", kind: "spawn", label: "New agent · codex", detail: "ws11-e2e · spawned by ws11-team", runOnComputerName: "Main computer", position: 3, estimate: "9 min", state: "queued", queuedAt: minutesAgo(now, 1) },
  ];
}

export function fixtureRules(now: Clock): PermissionRule[] {
  const rule = (id: string, scope: PermissionRule["scope"], scopeLabel: string, originLabel: string, commandKind: PermissionRule["commandKind"], matchPrefix: string[], useCount: number, lastMin: number, leftDays: number): PermissionRule => ({
    id, scope, scopeLabel, originLabel, commandKind, matchPrefix, createdVia: "studio", useCount, lastUsedAt: minutesAgo(now, lastMin), createdAt: minutesAgo(now, 3_000),
    expiresAt: minutesAgo(now, -leftDays * 1_440), revision: 0,
  });
  return [
    rule("rule-tests", "agent", "ux-pass", "ux-pass", "run_tests", ["pnpm", "vitest", "run"], 14, 3, 30),
    rule("rule-commit", "agent", "ws9-d2-runs", "ws9-d2-runs", "git_commit_own_branch", ["git", "commit"], 6, 60, 5),
    rule("rule-install", "project", "matrix-os", "ws6-rabbits", "install_deps_frozen", ["pnpm", "install", "--frozen-lockfile"], 6, 60, 30),
    rule("rule-read", "project", "kiki", "docs-sync", "read_outside_worktree", [], 22, 12, 30),
  ];
}

export const FIXTURE_HARD_DENY = [...HARD_DENY_KINDS];

export function fixtureActivity(now: Clock, rules: readonly PermissionRule[]): MissionActivity {
  return {
    suggestion: { approvalId: "apr-ux-1", agentLabel: "ux-pass", commandKind: "run_tests", count: 7 },
    approvals: [
      { approvalId: "apr-ux-1", agentLabel: "ux-pass", harness: "antigravity", computerName: "Main computer", projectLabel: "matrix-os", command: "pnpm vitest run tests/ui/agents", commandKind: "run_tests", hardDeny: null, detail: "bound · 1:42 left", suggestedPrefix: ["pnpm", "vitest", "run", "tests/**"], ruleCapReached: false },
      { approvalId: "apr-ws4-1", agentLabel: "ws4-agents", harness: "codex", computerName: "Main computer", projectLabel: "matrix-os", command: "git push origin main", commandKind: null, hardDeny: "git_push_protected", detail: "hard deny · approve once only", suggestedPrefix: [], ruleCapReached: false },
      { approvalId: "apr-ws6-1", agentLabel: "ws6-rabbits", harness: "claude", computerName: "build-server", projectLabel: "matrix-os", command: "pnpm install", commandKind: "install_deps", hardDeny: null, detail: "no rule for matrix-os", suggestedPrefix: ["pnpm", "install"], ruleCapReached: false },
    ],
    today: [
      { agentLabel: "ux-pass", harness: "antigravity", summary: "9 asked · 7 Run tests" },
      { agentLabel: "ws4-agents", harness: "codex", summary: "1 Push to main · denied" },
      { agentLabel: "ws6-rabbits", harness: "claude", summary: "2 asked · rule covered 5" },
    ],
    ruleCount: rules.length,
    ruleUses: rules.reduce((sum, rule) => sum + rule.useCount, 0),
    needsYou: [
      { id: "ny-auth", kind: "auth", nodeId: "ws4-agents", agentLabel: "ws4-agents", harness: "codex", computerName: "Main computer", title: "Codex signed out", detail: "Provider readiness: not signed in · bound to this agent", actionTarget: "Codex", at: minutesAgo(now, 13) },
      { id: "ny-usage", kind: "out_of_usage", nodeId: "ws15-billing", agentLabel: "ws15-billing", harness: "claude", computerName: "Main computer", title: "Claude Max is out of usage", detail: "Resets 13:52 · paused safely", actionTarget: "Codex", at: minutesAgo(now, 30) },
      { id: "ny-stalled", kind: "stalled", nodeId: "ws9-d2-runs", agentLabel: "ws9-d2-runs", harness: "claude", computerName: "Main computer", title: "No progress for 42m", detail: "Last output 13:58", actionTarget: null, at: minutesAgo(now, 42) },
      { id: "ny-maybe", kind: "maybe_input", nodeId: "perf-trace", agentLabel: "perf-trace", harness: "pi", computerName: "build-server", title: "Might be waiting for input", detail: "Screen unchanged 60 s · ends with (y/n)", actionTarget: null, at: minutesAgo(now, 2) },
    ],
  };
}

export function fixtureCapacity(story: MissionStory): CapacityOverview {
  return {
    reclaim: story === "pressure" ? [{
      id: "rc-1", computerId: "computer:this-mac", computerName: "This computer", pressure: "critical", signal: "PSI 14% · swap +2.1 GB · 1.2/16 GB free", state: "proposed", revision: 0,
      items: [
        { id: "rc-1a", kind: "agent_process_tree", label: "ws9-docs · opencode (finished 40m ago)", bytes: 1_400_000_000, undo: "undo: restart" },
        { id: "rc-1b", kind: "orphaned_dev_server", label: "Orphaned server :5174", bytes: 2_700_000_000, undo: "undo: restart" },
        { id: "rc-1c", kind: "stale_build_cache", label: "Stale build cache · ~/matrix-os/.turbo", bytes: 1_900_000_000, undo: "rebuilds automatically" },
        { id: "rc-1d", kind: "finished_worktree", label: "Worktree ws9-d1 (merged)", bytes: 200_000_000, undo: "Trash 24h" },
      ],
      neverTouched: ["3 active agents", "2 unsaved editors", "1 uncommitted worktree", "Pinned items (:3000)", "Your home files"],
    }] : [],
    jobComputers: story === "archive" ? [{ id: "job-7", goalId: "ws9", label: "job-7", state: "destroyed", archiveExpiresAt: "2027-03-08T00:00:00.000Z" }] : [],
    pausedComputerIds: story === "pressure" ? ["computer:this-mac"] : [],
    plan: story === "placement" ? {
      goalId: "ws9", goalLabel: "WS-9 D2", basis: "est. from 12 runs", reservePct: 20,
      rows: [
        { id: "pl-1", label: "ws9-d2a-runs", detail: "claude · est ~3.1 GB", computerName: "Main computer", loadPct: 56, note: "9.8 GB free after", state: "placed", queuePosition: null, eta: null },
        { id: "pl-2", label: "ws9-d2b-ui", detail: "antigravity · est ~2.4 GB", computerName: "Main computer", loadPct: 66, note: "7.4 GB free after", state: "placed", queuePosition: null, eta: null },
        { id: "pl-3", label: "ws9-e2e (Playwright)", detail: "shell · heavy · est ~6.0 GB", computerName: "build-server", loadPct: 98, note: "saturated · waits for room", state: "queued", queuePosition: 1, eta: "~12 min" },
        { id: "pl-4", label: "ws9-docs", detail: "opencode · est ~0.8 GB", computerName: "This computer", loadPct: 80, note: "3.1 GB free after", state: "placed", queuePosition: null, eta: null },
        { id: "pl-5", label: "ws9-race (3 entries)", detail: "codex ×3 · est ~7.5 GB", computerName: null, loadPct: null, note: "no computer has 7.5 GB free", state: "needs_capacity", queuePosition: null, eta: null },
      ],
      suggestion: {
        jobLabel: "ws9-race", title: "ws9-race needs 7.5 GB", budgetLeftMinor: 3_100, budgetMinor: 5_000,
        options: [
          { id: "opt-job", kind: "job_computer", title: "Temporary job computer · 16 GB", detail: "~$0.09/h · ~$0.30 · auto-shutdown", recommended: true },
          { id: "opt-wait", kind: "wait", title: "Wait for build-server", detail: "after ws9-e2e · ~25 min", recommended: false },
          { id: "opt-resize", kind: "resize", title: "Resize Main computer to 64 GB", detail: "+$100/mo · restarts", recommended: false },
        ],
      },
    } : null,
  };
}

export function fixtureQuote(now: Clock, goalId: string, jobLabel: string): JobComputerQuote {
  return {
    quoteId: "quote-1", goalId, jobLabel, size: "16 GB · 8 vCPU", region: "EU · same as Main", budgetCapMinor: 200, autoShutdown: "Jobs done or 30m idle",
    estimateMinor: 30, budgetLeftMinor: 3_100, saveYourself: "downloads & files outside worktree", expiresAt: minutesAgo(now, -15),
    retention: [
      { what: "Branch and PR", where: "GitHub (pushed before destroy)", howLong: "Repo lifetime", kept: true },
      { what: "Agent pages & results", where: "Main computer DB", howLong: "Goal lifetime", kept: true },
      { what: "Worktree git bundle", where: "Goal Archive", howLong: "90d · then ask", kept: true },
      { what: "Logs, tests, screenshots", where: "Goal Archive", howLong: "90d · then ask", kept: true },
      { what: "Lessons & skills", where: "Main computer", howLong: "kept", kept: true },
      { what: "Caches, builds (unless pinned)", where: null, howLong: "deleted with the computer", kept: false },
      { what: "Secrets & sessions", where: null, howLong: "never archived", kept: false },
    ],
  };
}
