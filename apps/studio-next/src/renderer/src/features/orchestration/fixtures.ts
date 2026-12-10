import type { GoalDetail, GoalSummary } from "@matrix-os/contracts/agents-mission";

/**
 * DESIGN FIXTURE (`?fixture=figma`, dev builds only) for section 94: the plan, the goal page and the
 * conductor rows drawn in 94.1, 94.4, 94.6 and 94.7. The conductor events, nudges, watches, hooks and
 * goal caps have no gateway route yet (see requests/studio-next-gaps.md, browser-orchestration), so
 * live sessions show what the gateway has and say what is missing.
 */

const now = Date.now();
const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const stamp = { source: "agents" as const, observedAt: at(2), stale: false };

const summary = (id: string, title: string, state: GoalSummary["state"], extra: Partial<GoalSummary> = {}): GoalSummary => ({
  id, title, subtitle: "", state, specPath: null, specState: "missing", specChangedAt: null, layersDone: 0, layersPlanned: 0, prLine: null, ci: "unknown",
  findingsLine: null, qa: "not_reported", lastActivity: "", needsYouCount: 0, agentCount: 0, stamp, revision: 1, ...extra,
});

const detail = (goal: GoalSummary, extra: Partial<GoalDetail>): GoalDetail => ({
  goal, context: "", stall: null, layers: [], findings: [], qa: [], children: [], archive: null,
  sources: { layers: stamp, findings: "from GitHub · 2m ago", qa: null, agentsAt: at(2) }, ...extra,
});

export const FIXTURE_DETAILS: GoalDetail[] = [
  detail(summary("goal-pages", "Ship pages", "on_track", { specPath: "specs/2800-pages/spec.md", specState: "ok", layersPlanned: 5, subtitle: "6 agents · build-server, Main computer" }), {
    context: "Studio v2 launch · 6 agents planned",
    plan: {
      programId: "studio-v2", clientRequestId: "6a1f2b8e-2c51-4e0e-9f43-7a2b1c0d9e11", title: "Ship pages", plannedLayers: 5, specPath: "specs/2800-pages/spec.md", specComputerId: "primary",
      computerIds: ["build-server", "primary", "this-mac"], agentMix: [{ harness: "claude", count: 4 }, { harness: "codex", count: 2 }],
      needsYouRouting: "inbox", stopAt: { budgetMinor: 2500, maxHours: 3 },
    },
    orchestration: { state: "awaiting_approval", allPaused: false },
    layers: [
      { ordinal: 1, title: "Page view and markdown", prNumber: null, branch: null, state: "planned", reviewScore: null, ci: "unknown" },
      { ordinal: 2, title: "Review mode", prNumber: null, branch: null, state: "planned", reviewScore: null, ci: "unknown" },
      { ordinal: 3, title: "Spec board", prNumber: null, branch: null, state: "planned", reviewScore: null, ci: "unknown" },
      { ordinal: 4, title: "Share and team space", prNumber: null, branch: null, state: "planned", reviewScore: null, ci: "unknown" },
      { ordinal: 5, title: "Verify · Greptile 5/5, UI review", prNumber: null, branch: null, state: "planned", reviewScore: null, ci: "unknown" },
    ],
  }),
  detail(summary("goal-ws9", "WS-9 Desktop, files, browser", "needs_you", { specState: "ok", layersDone: 2, layersPlanned: 5, agentCount: 4, needsYouCount: 1, prLine: "#4201 stack · 3/5 · CI ✓ · 2 merged", lastActivity: "Paused · $25 cap reached" }), {
    context: "Studio v2 launch · 4 agents · build-server, Main computer",
    plan: {
      programId: "studio-v2", clientRequestId: "0c2d1e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f", title: "WS-9 Desktop, files, browser", plannedLayers: 5, computerIds: ["build-server", "primary"],
      agentMix: [{ harness: "claude", count: 2 }, { harness: "codex", count: 2 }], needsYouRouting: "inbox", stopAt: { budgetMinor: 2500, maxHours: null },
    },
    orchestration: { state: "paused", allPaused: false },
    layers: [
      { ordinal: 1, title: "Files tab", prNumber: 4201, branch: "ws9-a", state: "merged", reviewScore: 5, ci: "pass" },
      { ordinal: 2, title: "Browser runs", prNumber: 4202, branch: "ws9-b", state: "merged", reviewScore: 5, ci: "pass" },
      { ordinal: 3, title: "Routed browser", prNumber: 4203, branch: "ws9-c", state: "review", reviewScore: 3, ci: "pass" },
      { ordinal: 4, title: "Take control", prNumber: null, branch: "ws9-d", state: "in_progress", reviewScore: null, ci: "running" },
      { ordinal: 5, title: "Verify", prNumber: null, branch: null, state: "planned", reviewScore: null, ci: "unknown" },
    ],
    children: [
      { nodeId: "ws9-d2", label: "ws9-d2", harness: "claude", state: "blocked", computerName: "build-server", placement: "own worktree", lastLine: "no output for 25m" },
      { nodeId: "ws9-d1", label: "ws9-d1", harness: "codex", state: "working", computerName: "build-server", placement: "own worktree", lastLine: "turn ended · 3 files changed" },
      { nodeId: "ws9-v1", label: "ws9-v1", harness: "codex", state: "working", computerName: "Main computer", placement: "tab", lastLine: "verifying layer 2" },
    ],
  }),
];

export interface TimelineEvent { at: string; actor: string; actorKind: "conductor" | "agent" | "github" | "orchestrator"; harness?: string; text: string; tag: string; tone: "needs-you" | "info" | "done" | "neutral" }

/** 94.7 · conductor events (FIXTURE: no goal event stream yet). */
export const FIXTURE_TIMELINE: TimelineEvent[] = [
  { at: "14:32", actor: "conductor", actorKind: "conductor", text: "ws9-d2 idle 25 min → nudged: “report or ask”", tag: "Nudge 2 of 3", tone: "needs-you" },
  { at: "14:30", actor: "ws9-d1", actorKind: "agent", harness: "codex", text: "turn ended · 3 files changed", tag: "", tone: "neutral" },
  { at: "14:21", actor: "ws9-d1", actorKind: "agent", harness: "codex", text: "asked “Where should page history live?” → Hamed chose A", tag: "Question", tone: "info" },
  { at: "14:05", actor: "conductor", actorKind: "conductor", text: "layer 2 done → spawned verifier ws9-v1", tag: "Spawn", tone: "done" },
  { at: "13:58", actor: "github", actorKind: "github", text: "PR #4201 review 3/5 → woke ws9-d2", tag: "PR", tone: "neutral" },
  { at: "13:40", actor: "conductor", actorKind: "conductor", text: "Claude Max at 90% → suggested Move", tag: "Limit", tone: "neutral" },
  { at: "13:12", actor: "orchestrator", actorKind: "orchestrator", text: "plan approved by Hamed · 5 layers, $40 cap", tag: "Plan", tone: "neutral" },
];

export const FIXTURE_NUDGES = [
  { agent: "ws9-d2", harness: "claude", used: 2 },
  { agent: "ws9-d1", harness: "codex", used: 0 },
  { agent: "ws9-v1", harness: "codex", used: 1 },
];

export interface WatchRow { when: string; does: string; last: string; on: boolean }
/** 94.4 · conductor watches (FIXTURE). */
export const FIXTURE_WATCHES: WatchRow[] = [
  { when: "idle 25 min", does: "Nudge: report or ask", last: "12m ago", on: true },
  { when: "blocked", does: "Notify me + phone", last: "1h ago", on: true },
  { when: "layer done", does: "Spawn a verifier", last: "3h ago", on: true },
  { when: "pr review < 5", does: "Wake the author", last: "—", on: true },
  { when: "limit 90%", does: "Suggest Move", last: "20m ago", on: true },
  { when: "ci = fail", does: "Wake the author", last: "yesterday", on: false },
];

export interface HookRow { harness: string; label: string; events: string; state: "installed" | "install" | "built_in" }
/** 94.4 · per-harness hooks (FIXTURE). */
export const FIXTURE_HOOKS: HookRow[] = [
  { harness: "claude", label: "Claude Code", events: "Stop · Notification · PreToolUse", state: "installed" },
  { harness: "codex", label: "Codex", events: "turn complete · permission", state: "installed" },
  { harness: "antigravity", label: "Antigravity", events: "hooks.json", state: "install" },
  { harness: "opencode", label: "OpenCode", events: "permission.asked", state: "install" },
  { harness: "pi", label: "Pi", events: "Reports through matrix agents", state: "built_in" },
];

export const FIXTURE_CAPS = { atOnce: 6, atOnceMax: 12, depth: 2, depthMax: 4, spawnsPerMinute: 6, spawnsMax: 6, spentMinor: 2500 };
