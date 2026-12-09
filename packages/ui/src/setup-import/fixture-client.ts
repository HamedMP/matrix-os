import type { SetupImportClient } from "@matrix-os/client";
import type { DetectedTool, ImportRun, ImportSource, PreviewItem, ScanResult } from "@matrix-os/contracts/setup-import";
import { fixtureCall, minutesAgo, type FixtureOptions } from "../studio-section/fixture.js";

type ToolSeed = [ImportSource, string, boolean, number, number, number, number, string];
const TOOLS: ToolSeed[] = [
  ["claude-code", "Claude Code", true, 1240, 14, 4, 0, "~/.claude/projects"],
  ["codex", "Codex CLI", true, 418, 6, 2, 0, "~/.codex/sessions"],
  ["herdr", "Herdr", true, 0, 0, 0, 6, "~/.config/herdr"],
  ["cursor", "Cursor", true, 312, 0, 0, 0, "~/.cursor/projects"],
  ["opencode", "OpenCode", true, 96, 3, 0, 0, "~/.local/share/opencode"],
  ["conductor", "Conductor", false, 0, 0, 0, 0, "~/conductor/workspaces"],
  ["pi", "Pi", false, 0, 0, 0, 0, "~/.pi/agent/sessions"],
];

const PREVIEW: PreviewItem[] = [
  { id: "item-panes", source: "herdr", kind: "live_pane", label: "6 live panes · attach in place", conflict: false, secretsStripped: 0, rejected: null },
  { id: "item-skill", source: "claude-code", kind: "skill", label: "skill: release-notes", conflict: true, secretsStripped: 0, rejected: null },
  { id: "item-mcp", source: "claude-code", kind: "mcp", label: "4 MCP servers", conflict: false, secretsStripped: 3, rejected: null },
  { id: "item-rule", source: "codex", kind: "config", label: "rule: allow sudo *", conflict: false, secretsStripped: 0, rejected: "Grants root; never imported" },
  { id: "item-history", source: "cursor", kind: "transcript_batch", label: "312 agent transcripts", conflict: false, secretsStripped: 0, rejected: null },
];

/** In-memory `SetupImportClient` for the skeleton (flag `studio_v2_setup_import`). */
export function createSetupImportFixtureClient(options: FixtureOptions = {}): SetupImportClient {
  const now = options.now ?? (() => new Date());
  const empty = options.scenario === "empty";
  let run: ImportRun | null = null;

  const scan = (computerId: string): ScanResult => ({
    computerId, computerName: computerId === "local" ? "This Mac" : computerId, scannedAt: now().toISOString(),
    tools: TOOLS.map(([source, label, found, sessions, skills, mcps, livePanes, path]): DetectedTool => ({
      source, label, found: !empty && found, counts: empty || !found ? { sessions: 0, skills: 0, mcps: 0, livePanes: 0 } : { sessions, skills, mcps, livePanes }, paths: [path],
    })),
  });

  const mustRun = (runId: string): ImportRun => {
    if (!run || run.id !== runId) throw new Error("not_found");
    return run;
  };

  return {
    scan: ({ computerId }, call) => fixtureCall(options, () => scan(computerId), call?.signal),
    runs: {
      create: ({ computerId, sources }, call) => fixtureCall(options, () => {
        const picked = new Set(sources);
        const items = PREVIEW.filter((item) => picked.has(item.source)).map((item) => ({ ...item, status: "pending" as const, error: null }));
        run = { id: "run-1", computerId, status: "preview", sources, items, counts: { imported: 0, skipped: 0, failed: 0, total: items.length }, pausedReason: null, keychainKeys: 3, revision: 0, createdAt: minutesAgo(now, 0) };
        return run;
      }, call?.signal),
      get: ({ runId }, call) => fixtureCall(options, () => mustRun(runId), call?.signal),
      apply: ({ runId, choices, baseRevision }, call) => fixtureCall(options, () => {
        const current = mustRun(runId);
        if (current.revision !== baseRevision) throw new Error("conflict");
        const items = current.items.map((item) => {
          if (item.rejected || choices[item.id] === "skip") return { ...item, status: "skipped" as const };
          if (item.kind === "transcript_batch") return { ...item, status: "failed" as const, error: "2 corrupt lines in Cursor log" };
          return { ...item, status: "imported" as const };
        });
        const count = (status: string) => items.filter((item) => item.status === status).length;
        run = { ...current, items, status: count("failed") > 0 ? "partial" : "completed", counts: { imported: count("imported"), skipped: count("skipped"), failed: count("failed"), total: items.length }, revision: current.revision + 1 };
        return run;
      }, call?.signal),
      undoItem: ({ runId, itemId }, call) => fixtureCall(options, () => {
        const current = mustRun(runId);
        const items = current.items.map((item) => (item.id === itemId && item.status === "imported" ? { ...item, status: "undone" as const } : item));
        run = { ...current, items, counts: { ...current.counts, imported: items.filter((item) => item.status === "imported").length }, revision: current.revision + 1 };
        return run;
      }, call?.signal),
      welcomeReport: (_input, call) => fixtureCall(options, () => (empty
        ? { status: "unavailable" as const, reason: "not_enough_sessions" as const }
        : {
          status: "ready" as const, sessions: 2192, activeHours: 340, estimatedApiValueMinor: 184_000, cacheHitPct: 71,
          harnesses: [{ source: "claude-code" as const, sessions: 1240 }, { source: "codex" as const, sessions: 418 }, { source: "cursor" as const, sessions: 312 }],
          findings: ["Repeated pnpm test failures", "Context limit restarts", "Single harness most days"], academySeeded: true,
        }), call?.signal),
    },
  };
}
