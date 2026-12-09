import type { AgentBlock, AgentPage, AgentRef, Backlink, MentionTarget } from "@matrix-os/contracts/agents-mission";
import { minutesAgo } from "../studio-section/fixture.js";

/** Agent pages from Figma 85.14-85.17: the coordinator and its ws9-d1-broker child, as ordered blocks. */
type Clock = () => Date;

const PROGRAM: AgentRef = { lineageId: "studio-v2", label: "Studio v2 launch", harness: null };
const COORDINATOR: AgentRef = { lineageId: "coordinator", label: "coordinator", harness: "claude" };
const BROKER: AgentRef = { lineageId: "ws9-d1-broker", label: "ws9-d1-broker", harness: "codex" };
const RUNS: AgentRef = { lineageId: "ws9-d2-runs", label: "ws9-d2-runs", harness: "claude" };
const UI: AgentRef = { lineageId: "ws9-d2b-ui", label: "ws9-d2b-ui", harness: "antigravity" };

function coordinatorBlocks(now: Clock): AgentBlock[] {
  const at = (n: number) => ({ id: `b-co-${n}`, position: `a${n}`, revision: 0, createdAt: minutesAgo(now, 30 - n) });
  return [
    { ...at(1), kind: "message", author: "user", from: null, relation: null, headline: null, text: "Plan WS-9 D2, split it into D2a and D2b, and spawn the agents." },
    { ...at(2), kind: "message", author: "agent", from: null, relation: null, headline: null, text: "Plan written. Spawning three agents: the broker on Codex, the UI on Antigravity, QA on Pi." },
    { ...at(3), kind: "tool_call", name: "write", verb: "Wrote", summary: "specs/2787-desktop-files-browser/plan.md", meta: "+48 −6", state: "done" },
    { ...at(4), kind: "child_agent", child: BROKER, state: "finished_unread", computerName: "build-server", summary: "result returned 10:01" },
    { ...at(5), kind: "child_agent", child: RUNS, state: "blocked", computerName: "Main computer", summary: "wants to run pnpm install" },
    { ...at(6), kind: "child_agent", child: UI, state: "working", computerName: "Main computer", summary: "building Run card…" },
    { ...at(7), kind: "message", author: "envelope", from: BROKER, relation: "child", headline: "finished · delivered at idle turn 13:42", text: "Result: PR #4201 \"window leases + risk classifier\" · Greptile 5/5 · CI ✓\nHandoff: handoff/ws9-d1-result.md · 2 follow-ups · branch hamed/ws9-d1" },
    { ...at(8), kind: "embed", target: BROKER, blockId: "b-br-8", status: "live", snapshot: "#4201 · Window leases + risk classifier · Greptile 5/5 · CI ✓", lastSeenAt: minutesAgo(now, 0) },
    { ...at(9), kind: "approval", approvalId: "apr-runs-1", title: "ws9-d2-runs wants to run pnpm install", state: "pending",
      command: "pnpm install --frozen-lockfile", where: { project: "matrix-os", computerName: "Main computer" } },
    { ...at(10), kind: "note", text: "Restack D2a on @ws9-d1-broker/result before review." },
  ];
}

function brokerBlocks(now: Clock): AgentBlock[] {
  const at = (n: number) => ({ id: `b-br-${n}`, position: `a${n}`, revision: 0, createdAt: minutesAgo(now, 20 - n) });
  return [
    { ...at(1), kind: "message", author: "envelope", from: COORDINATOR, relation: "parent", headline: "brief", text: "Build D1: window leases + risk classifier." },
    { ...at(2), kind: "tool_call", name: "bash", verb: "Ran", summary: "pnpm vitest run tests/gateway/shared-browser", meta: "63 passed", state: "done" },
    { ...at(3), kind: "tool_call", name: "edit", verb: "Edited", summary: "packages/gateway/src/shared-browser/broker.ts", meta: "+142 −18", state: "done" },
    { ...at(4), kind: "tool_call", name: "gh", verb: "Opened", summary: "PR #4201", meta: "hamed/ws9-d1", state: "done" },
    { ...at(5), kind: "terminal_snapshot", lines: ["$ pnpm vitest run tests/gateway/shared-browser", "✓ broker-leases.test.ts (24)", "✓ risk-classifier.test.ts (214 fixtures)", "Test Files 6 passed · Tests 63 passed · 41s"] },
    { ...at(6), kind: "result", resultKind: "summary", title: "What changed", body: "Per-window leases + risk classifier (214 fixtures).", testRun: null, pr: null },
    { ...at(7), kind: "result", resultKind: "test_run", title: "Shared-browser suite", body: "", testRun: { passed: 63, failed: 0, durationSec: 41, runner: "vitest" }, pr: null },
    { ...at(8), kind: "result", resultKind: "pr", title: "Window leases + risk classifier", body: "", testRun: null, pr: { number: 4201, head: "hamed/ws9-d1", base: "main", reviewScore: 5, ci: "pass", additions: 412, deletions: 38, files: 9 } },
    { ...at(9), kind: "marker", text: "Returned to coordinator at its idle turn · 10:01" },
  ];
}

export function fixturePage(lineageId: string, now: Clock): AgentPage {
  if (lineageId === "coordinator") {
    return { agent: COORDINATOR, computerName: "Main computer", location: "~/matrix-os · main", parent: null, breadcrumbs: [PROGRAM, { lineageId: "computer:primary", label: "Main computer", harness: null }, COORDINATOR], blocks: coordinatorBlocks(now), nextCursor: null, catchingUp: false };
  }
  if (lineageId === BROKER.lineageId) {
    return { agent: BROKER, computerName: "build-server", location: "~/matrix-os · hamed/ws9-d1", parent: COORDINATOR, breadcrumbs: [PROGRAM, COORDINATOR, BROKER], blocks: brokerBlocks(now), nextCursor: null, catchingUp: false };
  }
  const me: AgentRef = { lineageId, label: lineageId, harness: "claude" };
  return {
    agent: me, computerName: "Main computer", location: "~/matrix-os", parent: COORDINATOR, breadcrumbs: [PROGRAM, COORDINATOR, me], nextCursor: null, catchingUp: false,
    blocks: [{ id: "b-x-1", position: "a1", revision: 0, createdAt: minutesAgo(now, 5), kind: "message", author: "envelope", from: COORDINATOR, relation: "parent", headline: "brief", text: `Brief for ${lineageId}.` }],
  };
}

export function fixtureBacklinks(lineageId: string, now: Clock): Backlink[] {
  if (lineageId === "coordinator") return [{ from: { lineageId: "brain:ws9-plan", label: "Brain · WS-9 plan", harness: null }, blockId: "b-co-3", kind: "embed", excerpt: "Embeds this page's plan.md block", at: minutesAgo(now, 9) }];
  if (lineageId !== BROKER.lineageId) return [];
  return [
    { from: COORDINATOR, blockId: "b-co-10", kind: "mention", excerpt: "\"Restack D2a on @ws9-d1-broker/result\"", at: minutesAgo(now, 4) },
    { from: RUNS, blockId: "b-br-8", kind: "embed", excerpt: "Live embed of the PR result", at: minutesAgo(now, 6) },
    { from: { lineageId: "brain:ws9-plan", label: "Brain · WS-9 plan", harness: null }, blockId: "b-br-6", kind: "mention", excerpt: "\"D1 landed as #4201\"", at: minutesAgo(now, 8) },
  ];
}

const MENTIONS: MentionTarget[] = [
  { kind: "result", resultKind: "pr", lineageId: BROKER.lineageId, blockId: "b-br-8", label: "ws9-d1-broker/result · PR #4201", detail: "pull request · 10:01", archived: false },
  { kind: "result", resultKind: "test_run", lineageId: BROKER.lineageId, blockId: "b-br-7", label: "ws9-d1-broker/result · Shared-browser suite", detail: "test run · 63 passed", archived: false },
  { kind: "file", lineageId: BROKER.lineageId, blockId: null, label: "ws9-d1-broker/handoff/ws9-d1-result.md", detail: "file · 2.1 KB", archived: false },
  { kind: "agent", lineageId: RUNS.lineageId, blockId: null, label: "ws9-d2-runs", detail: "claude · needs you · Main computer", archived: false },
  { kind: "agent", lineageId: UI.lineageId, blockId: null, label: "ws9-d2b-ui", detail: "antigravity · working · Main computer", archived: false },
  { kind: "brain_note", lineageId: "brain:ws9-plan", blockId: null, label: "[[WS-9 plan]]", detail: "note · ~/brain/work", archived: false },
];

export function fixtureMentions(q: string): MentionTarget[] {
  const needle = q.trim().toLowerCase();
  return needle ? MENTIONS.filter((target) => target.label.toLowerCase().includes(needle)) : MENTIONS;
}
