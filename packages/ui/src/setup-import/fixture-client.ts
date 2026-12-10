import type { SetupImportClient } from "@matrix-os/client";
import type { DetectedTool, ImportRun, ImportRunItem, ImportSource, PreviewItem, ScanResult, ScanTarget, WelcomeReport } from "@matrix-os/contracts/setup-import";
import { fixtureCall, minutesAgo, type FixtureOptions } from "../studio-section/fixture.js";
import { SOURCE_LABEL } from "./setup-import-model.js";

type ToolSeed = [ImportSource, boolean, [number, number, number, number], string[], string[]];
// [source, found, [sessions, skills, mcps, livePanes], highlights, paths] — Figma 87.5.
const TOOLS: ToolSeed[] = [
  ["claude-code", true, [1240, 14, 4, 0], ["1,240 sessions", "14 skills", "4 MCPs"], ["~/.claude/projects", "settings.json"]],
  ["codex", true, [418, 6, 2, 0], ["418 sessions", "6 skills", "2 MCPs"], ["~/.codex/sessions", "config.toml"]],
  ["herdr", true, [0, 0, 0, 6], ["6 live panes", "3 worktrees"], ["~/.config/herdr", "attach in place"]],
  ["orca", true, [0, 0, 0, 0], ["5 workspaces", "2 bots", "keybindings"], ["~/.orca", "orca.yaml", "worktrees"]],
  ["t3code", true, [84, 0, 0, 0], ["84 threads", "3 projects", "settings"], ["~/.t3/userdata/statev2.sqlite"]],
  ["cursor", true, [312, 0, 0, 0], ["312 agent transcripts", "rules"], ["~/.cursor/projects/agent-transcripts"]],
  ["conductor", false, [0, 0, 0, 0], [], ["~/conductor/workspaces", "settings.toml"]],
  ["opencode", true, [96, 3, 0, 0], ["96 sessions", "3 skills"], ["~/.local/share/opencode/opencode.db"]],
  ["pi", false, [0, 0, 0, 0], [], ["~/.pi/agent/sessions", "models.json"]],
  ["openclaw", false, [0, 0, 0, 0], [], ["~/.openclaw/workspace", "SOUL.md"]],
  ["antigravity", true, [42, 5, 0, 0], ["42 conversations", "5 skills", "MCPs"], ["~/.gemini/antigravity-cli/brain"]],
  ["generic", true, [0, 0, 0, 0], ["Drop .jsonl or folder"], ["Any agent on disk"]],
];

const PREVIEW: PreviewItem[] = [
  { id: "item-herdr-panes", source: "herdr", kind: "live_pane", label: "Herdr panes", count: 4, summary: "4 Herdr", conflict: false, secretsStripped: 0, rejected: null },
  { id: "item-tmux-panes", source: "generic", kind: "live_pane", label: "tmux panes", count: 2, summary: "2 tmux", conflict: false, secretsStripped: 0, rejected: null },
  { id: "item-mcps", source: "claude-code", kind: "mcp", label: "MCP servers", count: 6, summary: "Secrets stay local.", conflict: false, secretsStripped: 3, rejected: null },
  { id: "item-skills", source: "claude-code", kind: "skill", label: "Skills and agents", count: 26, summary: "26 new", conflict: false, secretsStripped: 0, rejected: null },
  { id: "item-deploy", source: "claude-code", kind: "skill", label: "deploy.md", count: 1, summary: "deploy.md", conflict: true, secretsStripped: 0, rejected: null },
  { id: "item-review", source: "codex", kind: "skill", label: "review-pr.md", count: 1, summary: "review-pr.md", conflict: true, secretsStripped: 0, rejected: null },
  { id: "item-projects", source: "claude-code", kind: "project", label: "Projects & worktrees", count: 19, summary: "12 projects · 7 worktrees", conflict: false, secretsStripped: 0, rejected: null },
  { id: "item-history", source: "claude-code", kind: "transcript_batch", label: "History archive", count: 2192, summary: "2,192 sessions", conflict: false, secretsStripped: 0, rejected: null },
  { id: "item-rule", source: "codex", kind: "config", label: "rule: allow sudo *", count: 1, summary: "Grants root", conflict: false, secretsStripped: 0, rejected: "Grants root; never imported" },
];

const HISTORY_BYTES = 284e6;
const TARGETS: ScanTarget[] = [
  { computerId: "local", computerName: "This computer", toolsFound: 6 },
  { computerId: "node-thinkpad", computerName: "old-thinkpad", toolsFound: 3 },
  { computerId: "node-build", computerName: "build-server", toolsFound: 2 },
];

/** In-memory `SetupImportClient` behind `studio_v2_setup_import` and in tests (Figma 87.5-87.8 data). */
export function createSetupImportFixtureClient(options: FixtureOptions & { stepsToFinish?: number } = {}): SetupImportClient {
  const now = options.now ?? (() => new Date());
  const empty = options.scenario === "empty";
  const steps = options.stepsToFinish ?? 6;
  let run: ImportRun | null = null;
  let step = 0;

  const scan = (computerId: string): ScanResult => ({
    computerId, computerName: TARGETS.find((target) => target.computerId === computerId)?.computerName ?? computerId, scannedAt: now().toISOString(),
    tools: TOOLS.map(([source, found, [sessions, skills, mcps, livePanes], highlights, paths]): DetectedTool => ({
      source, label: SOURCE_LABEL[source], found: !empty && found,
      counts: empty || !found ? { sessions: 0, skills: 0, mcps: 0, livePanes: 0 } : { sessions, skills, mcps, livePanes },
      highlights: empty || !found ? [] : highlights, paths,
    })),
  });

  const mustRun = (runId: string): ImportRun => {
    if (!run || run.id !== runId) throw new Error("not_found");
    return run;
  };
  const save = (next: ImportRun): ImportRun => {
    run = { ...next, revision: next.revision + 1 };
    return run;
  };
  const tally = (items: ImportRunItem[], skippedDuplicates: number) => ({
    imported: items.filter((item) => item.status === "imported").length,
    skipped: items.filter((item) => item.status === "skipped").length + skippedDuplicates,
    failed: items.filter((item) => item.status === "failed").length,
    total: items.length,
  });

  /** Each read moves the history stream on, until the run finishes and insights are ready. */
  const advance = (current: ImportRun): ImportRun => {
    if (current.status !== "running") return current;
    step = Math.min(steps, step + 1);
    const finished = step >= steps;
    const done = Math.round(1842 + ((2192 - 1842) * step) / steps);
    const items = current.items.map((item): ImportRunItem => item.kind !== "transcript_batch" || item.status !== "running" ? item
      : finished ? { ...item, status: "imported", progress: null, summary: "1,970 sessions · 2 corrupt lines skipped" }
        : { ...item, progress: { done: Math.round(240e6 + (44e6 * step) / steps), total: HISTORY_BYTES, unit: "bytes", ratePerSec: 18e6 } });
    return save({
      ...current, items, status: finished ? "completed" : "running", progress: { done: finished ? 2192 : done, total: 2192 },
      counts: tally(items, 41), checkpointAt: now().toISOString(), insights: finished ? (current.insights === "skipped" ? "skipped" : "done") : current.insights,
    });
  };

  return {
    targets: (call) => fixtureCall(options, () => (empty ? TARGETS.map((target) => ({ ...target, toolsFound: 0 })) : TARGETS), call?.signal),
    scan: ({ computerId }, call) => fixtureCall(options, () => scan(computerId), call?.signal),
    runs: {
      create: ({ computerId, sources }, call) => fixtureCall(options, () => {
        const picked = new Set(sources);
        const items = PREVIEW.filter((item) => picked.has(item.source) || (item.source === "generic" && picked.has("herdr")))
          .map((item): ImportRunItem => ({ ...item, status: "pending", error: null, needsVault: 0, progress: null }));
        step = 0;
        run = {
          id: "run-1", computerId, status: "preview", sources, items, counts: { imported: 0, skipped: 0, failed: 0, total: items.length }, progress: { done: 0, total: 2192 },
          checkpointAt: null, historyBytes: HISTORY_BYTES, recentDays: 30, corruptLines: 0, pausedReason: null, insights: "queued", keychainKeys: 3, revision: 0, createdAt: minutesAgo(now, 0),
        };
        return run;
      }, call?.signal),
      get: ({ runId }, call) => fixtureCall(options, () => advance(mustRun(runId)), call?.signal),
      apply: ({ runId, choices, baseRevision }, call) => fixtureCall(options, () => {
        const current = mustRun(runId);
        if (current.revision !== baseRevision) throw new Error("conflict");
        const items = current.items.map((item): ImportRunItem => {
          if (item.rejected || choices[item.id] === "skip") return { ...item, status: "skipped" };
          if (item.kind === "transcript_batch") return { ...item, status: "running", progress: { done: 240e6, total: HISTORY_BYTES, unit: "bytes", ratePerSec: 18e6 } };
          if (item.kind === "mcp") return { ...item, status: "imported", needsVault: item.secretsStripped };
          return { ...item, status: "imported" };
        });
        return save({ ...current, items, status: "running", counts: tally(items, 41), progress: { done: 1842, total: 2192 }, checkpointAt: now().toISOString(), corruptLines: 2 });
      }, call?.signal),
      undoItem: ({ runId, itemId }, call) => fixtureCall(options, () => {
        const current = mustRun(runId);
        const items = current.items.map((item): ImportRunItem => (item.id === itemId && item.status === "imported" ? { ...item, status: "undone" } : item));
        return save({ ...current, items, counts: tally(items, 41) });
      }, call?.signal),
      control: ({ runId, action, baseRevision }, call) => fixtureCall(options, () => {
        const current = mustRun(runId);
        if (current.revision !== baseRevision) throw new Error("conflict");
        if (action === "pause") return save({ ...current, status: "paused", pausedReason: "Paused at a checkpoint. Resume picks up here." });
        if (action === "resume") return save({ ...current, status: "running", pausedReason: null });
        if (action === "cancel") return save({ ...current, status: "cancelled", items: current.items.map((item) => (item.status === "running" ? { ...item, status: "pending", progress: null } : item)) });
        return save({ ...current, insights: "skipped" });
      }, call?.signal),
      welcomeReport: (_input, call) => fixtureCall(options, (): WelcomeReport => (empty
        ? { status: "unavailable", reason: "not_enough_sessions" }
        : {
          status: "ready", sessions: 1970, activeHours: 412, peakDays: "Tue–Thu", parallelism: 2.4, estimatedApiValueMinor: 184_000, cacheHitPct: 74,
          harnesses: [{ source: "claude-code", sessions: 1240 }, { source: "codex", sessions: 418 }, { source: "cursor", sessions: 214 }, { source: "opencode", sessions: 56 }, { source: "antigravity", sessions: 42 }],
          topSkills: [{ name: "commit", uses: 184 }, { name: "pr-review", uses: 122 }, { name: "tdd-loop", uses: 96 }],
          imported: { skills: 28, projects: 12, livePanes: 6, keysNeeded: 3 },
          findings: [
            { tag: "strong", title: "Parallel multi-harness", detail: "2.4 parallel sessions across Claude and Codex." },
            { tag: "quick_win", title: "Repeated failure: pnpm test (38×)", detail: "Pin test env in a project skill." },
            { tag: "opportunity", title: "Plan mode: 18% of tasks", detail: "6-min Academy lesson ready on your repo." },
          ],
          academySeeded: true,
        }), call?.signal),
    },
  };
}
