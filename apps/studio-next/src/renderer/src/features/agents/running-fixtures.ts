/**
 * DESIGN FIXTURE (dev builds only, `?fixture=figma`): the agents drawn in Figma 3c.1 `3039:4549`.
 * Never shown with live data.
 */
import type { ActivityInboxItem, AgentNode } from "@matrix-os/contracts/agents-orchestration";
import type { NodeEntry } from "./running-model";

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function node(id: string, name: string, harness: AgentNode["harness"], agentStatus: string, statusMessage: string, extra: Partial<AgentNode> = {}): AgentNode {
  return {
    id, computerId: null, workspaceId: "tws_fixture", tabId: `tt_${id}`, parentNodeId: null, spaceId: null, name, labels: { project: "matrix-os" },
    harness, template: null, placement: "tab", focus: false, lifetime: "outlive", state: "live", createdBy: "user", depth: 0, exitCode: null,
    agentStatus, statusMessage, pinned: false, archived: false, revision: 1, createdAt: minutesAgo(40), lastProgressAt: minutesAgo(2), ...extra,
  };
}

export const FIXTURE_NODES: NodeEntry[] = [
  { slot: "primary", node: node("ux-pass", "ux-pass", "codex", "blocked", "Allow codex to edit 3 files in packages/ui?") },
  { slot: "primary", node: node("flaky", "Flaky reconnect test", "claude", "blocked", "Run bun run test -- terminal?") },
  { slot: "primary", node: node("fix-ci", "fix-ci", "claude", "working", "Running tests again… 41s") },
  { slot: "this-mac", node: node("docs-sync", "docs-sync", "opencode", "working", "Updating docs/dev/mobile-shell.md") },
  { slot: "build-server", node: node("perf-trace", "perf-trace", "pi", "working", "Profiling terminal attach latency") },
  { slot: "primary", node: node("inbox", "Inbox triage", null, "working", "Reading 14 new emails", { template: "rabbit", labels: { project: "kiki" } }) },
  { slot: "build-server", node: node("deploy-check", "deploy-check", "claude", "error", "ECONNREFUSED 10.0.0.12:5432", { exitCode: 1 }) },
  { slot: "primary", node: node("review-3753", "review-3753", "codex", "done", "2 comments posted") },
  { slot: "this-mac", node: node("release-notes", "release-notes", "claude", "done", "release-notes/0.1.33.json") },
  { slot: "primary", node: node("osc", "Research: OSC status codes", "claude", "done", "Summary saved to notes", { labels: {} }) },
];

export const FIXTURE_LABELS: Record<string, string> = { primary: "Main computer", "this-mac": "This Mac", "build-server": "build-server" };

/** 5.2 Swarm: the two blocked agents' open questions, answered inline (Swarm only; Activity keeps its section 90 items). */
export const FIXTURE_SWARM_QUESTIONS: ReadonlyArray<{ slot: string; item: ActivityInboxItem }> = [
  question("ux-pass", "approval", "Allow codex to edit 3 files in packages/ui? Row.tsx, Section.tsx and model.ts change density tokens.", ["Approve", "Deny"]),
  question("flaky", "question", "Run bun run test -- terminal/reconnect? It restarts the terminal test gateway on Main.", ["Run it", "Not now"]),
];

function question(id: string, kind: "approval" | "question", preview: string, suggestedReplies: string[]): { slot: string; item: ActivityInboxItem } {
  return {
    slot: "primary",
    item: {
      id: `00000000-0000-4000-8000-0000000009${id === "ux-pass" ? "21" : "22"}`, source: "agent", sourceRef: `swarm:${id}`, kind, title: preview, preview,
      harness: null, computerId: null, target: { kind: "terminal", workspaceId: "tws_fixture", tabId: `tt_${id}` }, actions: [],
      state: "open", revision: 1, suggestedReplies, readAt: null, readDevice: null, snoozedUntil: null, seq: 1, createdAt: minutesAgo(2), updatedAt: minutesAgo(2),
    },
  };
}
