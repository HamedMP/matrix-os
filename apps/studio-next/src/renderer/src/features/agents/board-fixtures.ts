/**
 * DESIGN FIXTURE (dev builds only, `?fixture=figma`): the Board drawn in Figma 85.1 `3315:280850`
 * and the opened goal 85.2 `3315:281487`. Never shown with live data.
 */
import type { FleetAccount, GoalSummary, ProgramSummary } from "@matrix-os/contracts/agents-mission";
import type { FleetTile, GoalDetailView } from "./board-data";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const stamp = { source: "github" as const, observedAt: ago(2), stale: false };

export const FIXTURE_PROGRAM: ProgramSummary = {
  id: "studio-v2", name: "Studio v2 launch", goalCount: 17, agentCount: 41, computerCount: 3,
  counts: { on_track: 11, stalled: 2, needs_you: 3, failed: 1, done: 4 }, githubConnected: true,
};

function goal(id: string, title: string, subtitle: string, state: GoalSummary["state"], done: number, planned: number, prLine: string, findings: string, qa: GoalSummary["qa"], last: string, needs = 0, spec: GoalSummary["specState"] = "ok"): GoalSummary {
  return {
    id, title, subtitle, state, specPath: `specs/${id}/spec.md`, specState: spec, specChangedAt: null, layersDone: done, layersPlanned: planned,
    prLine, ci: "pass", findingsLine: findings, qa, lastActivity: last, needsYouCount: needs, agentCount: 4, stamp, revision: 1,
  };
}

export const FIXTURE_GOALS: GoalSummary[] = [
  goal("ws-1", "WS-1 Terminals & herdr-core", "6 agents · Stacks A–C · 2 computers", "on_track", 7, 9, "#4120 stack · 5/5 · CI ✓ · 5 merged", "0 open", "pass", "6m ago · ws1-c2 pushed"),
  goal("ws-4", "WS-4 Agents orchestration", "5 agents · A1–A6 · Main computer", "needs_you", 4, 6, "#4135 stack · 4/5 · CI ✓ · 3 merged", "2 P2", "not_reported", "13m ago · Codex signed out", 1),
  goal("ws-5", "WS-5 Chat & memory", "3 agents · R1–R8", "on_track", 3, 5, "#4150 stack · 5/5 · CI running", "1 P2", "not_reported", "2m ago · ws5-r8 committed"),
  goal("ws-6", "WS-6 Rabbits", "4 agents · A1–B6", "on_track", 5, 8, "#4161 stack · 5/5 · CI ✓ · 4 merged", "0 open", "not_reported", "9m ago · ws6-b2 opened #4168"),
  goal("ws-9", "WS-9 Desktop, files, browser", "4 agents · Stack D · 2 computers", "stalled", 2, 5, "#4201 stack · 3/5 · CI ✓ · 2 merged", "1 P1 · 2 P2", "not_reported", "Stalled 42m · ws9-d2 no progress"),
  goal("ws-11", "WS-11 Team & org", "3 agents · A1–D4", "failed", 3, 7, "#4178 stack · 4/5 · CI ✗ · 1 merged", "1 P1", "fail", "CI failed 8m ago · e2e-team", 0, "changed"),
  goal("ws-14", "WS-14 Voice & overlay", "2 agents · B1–B4", "on_track", 2, 4, "#4189 stack · 5/5 · CI ✓", "0 open", "not_reported", "21m ago · ws14-b2 ready"),
  goal("ws-15", "WS-15 Lifecycle & billing", "3 agents · C1–F1", "needs_you", 4, 7, "#4140 stack · 5/5 · CI ✓ · 2 merged", "1 P2", "not_reported", "Out of usage · Claude Max", 1),
];

export const FIXTURE_FLEET: FleetTile[] = [
  { slot: "primary", computerId: "main", name: "Main computer", state: "ok", line: "CPU 31% · RAM 44%", queued: 0 },
  { slot: "build-server", computerId: "build-server", name: "build-server", state: "busy", line: "CPU 71% · RAM 66%", queued: 0 },
  { slot: "kiki-staging", computerId: "kiki-staging", name: "kiki-staging", state: "offline", line: "Offline · 12m", queued: 0 },
];

function account(harness: string, label: string, pct: number): FleetAccount {
  return { accountId: `${harness}-1`, harness, label, level: "ok", fiveHourPct: pct, weeklyPct: null, resetsAt: null, weeklyResetsAt: null, agentCount: 3, runOutEstimate: null, observedAt: ago(1), stale: false };
}
export const FIXTURE_ACCOUNTS: FleetAccount[] = [account("claude", "Claude", 35), account("codex", "Codex", 18), account("gemini", "Gemini", 40)];

export const FIXTURE_DETAIL: GoalDetailView = {
  goal: FIXTURE_GOALS[4]!,
  context: "Studio v2 launch · 4 agents · build-server, Main computer",
  stall: { since: ago(42), reason: "ws9-d2-runs", detail: "Idle since 13:58 · Claude Max 96%.", moveToLabel: "Codex" },
  layers: [
    { ordinal: 1, title: "C4 agent tabs, Observe / Take control", prNumber: 4188, branch: null, state: "merged", reviewScore: 5, ci: "pass" },
    { ordinal: 2, title: "D1 window leases + risk classifier", prNumber: 4201, branch: null, state: "merged", reviewScore: 5, ci: "pass" },
    { ordinal: 3, title: "D2a runs, view relay", prNumber: 4207, branch: null, state: "review", reviewScore: 5, ci: "pass" },
    { ordinal: 4, title: "D2b run components", prNumber: 4212, branch: null, state: "in_progress", reviewScore: 3, ci: "running" },
    { ordinal: 5, title: "D3 Agent access + pre-approvals", prNumber: null, branch: null, state: "planned", reviewScore: null, ci: "unknown" },
  ],
  findings: [
    { severity: "P1", title: "View socket has no idle timeout · browser-relay.ts:88", path: null, line: null, prNumber: 4212 },
    { severity: "P2", title: "Thumbnail cache has no size cap · thumbnails.ts:41", path: null, line: null, prNumber: 4212 },
    { severity: "P2", title: "Missing bodyLimit on /browser/runs/:id/stop", path: null, line: null, prNumber: 4207 },
  ],
  qa: [{ surface: "web_desktop", result: "pass" }, { surface: "electron", result: "pass" }, { surface: "web_canvas", result: "not_reported" }, { surface: "mobile", result: "not_reported" }],
  children: [{ nodeId: "ws9-d2-runs", label: "ws9-d2-runs", harness: "claude", state: "blocked", computerName: "Main computer", placement: "own worktree", lastLine: "no output for 42m" }],
  sources: { layers: stamp, findings: "Greptile + human review", qa: { label: "visual-qa pane", at: ago(60) }, agentsAt: ago(4) },
  archive: null,
};
